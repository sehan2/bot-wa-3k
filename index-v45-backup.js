
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState,
    jidNormalizedUser
} from 'baileys';

import fs from 'node:fs';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

import config from './config.js';

import {
    isOwner,
    groupPermissions,
    isAdmin
} from './security.js';

import {
    handleModeration,
    autoModeration,
    moderationCommands
} from './moderation.js';

import {
    meetingCommands,
    handleMeeting,
    startMeetingScheduler
} from './meeting.js';

import {
    askAI,
    resetMemory,
    model
} from './ai.js';

process.umask(0o077);

// =========================================
// KONFIGURASI UTAMA
// =========================================

const VERSION = '4.5';

const PREFIX = config.prefix || '.';

const SERVER = process.platform === 'win32'
    ? 'Windows'
    : process.platform === 'linux'
        ? 'Linux'
        : process.platform;

const TAG_DELAY = config.tagCooldown || 300000;

const startedAt = Date.now();

const seenMessages = new Map();
const lastReply = new Map();
const tagCooldown = new Map();

const privateAI = new Set();

// =========================================
// DATABASE SETTINGS
// =========================================

const SETTINGS_FILE = new URL(
    './settings.json',
    import.meta.url
);

const TEMP_FILE = new URL(
    './settings.tmp',
    import.meta.url
);

let settings = {
    name: config.name,
    autoReply: config.autoReply,
    aiEnabled: config.aiEnabled,
    rules: {}
};

try {

    const saved = JSON.parse(
        fs.readFileSync(
            SETTINGS_FILE,
            'utf8'
        )
    );

    settings = {
        ...settings,
        ...saved
    };

} catch (err) {

    if (err.code !== 'ENOENT') {
        throw err;
    }
}

function saveSettings() {

    fs.writeFileSync(
        TEMP_FILE,
        JSON.stringify(settings, null, 2),
        { mode: 0o600 }
    );

    fs.renameSync(
        TEMP_FILE,
        SETTINGS_FILE
    );
}

// =========================================
// COMMAND SYSTEM
// =========================================

const publicCommands = new Set([
    'menu',
    'help',
    'ping',
    'ai',
    'translate',
    'reset',
    'info',
    'rules',
    'time',
    'uptime',
    'status',
    'privacy'
]);

const ownerCommands = new Set([

    ...moderationCommands,
    ...meetingCommands,

    'owner',
    'setname',
    'setrules',
    'autoreply',
    'aistatus',
    'listgroup',
    'tagall',
    'tagadmin'
]);

// =========================================
// CACHE SYSTEM
// =========================================

function cleanCache(map, ttl, max) {

    const now = Date.now();

    for (const [key, time] of map) {

        if (now - time > ttl) {
            map.delete(key);
        }
    }

    while (map.size > max) {

        map.delete(
            map.keys().next().value
        );
    }
}

function allowedNow(map, key, delay) {

    const now = Date.now();

    if (
        now - (map.get(key) || 0) < delay
    ) {
        return false;
    }

    map.set(key, now);

    return true;
}

// =========================================
// FORMAT PESAN
// =========================================

function formatMessage(body) {

    return `🤖 *${settings.name}*\n\n` +
        String(body).trim();
}

function cleanLegacy(body) {

    return String(body)

        .split('\n')

        .map(line => {

            if (/^\s*[╭╰]/u.test(line)) {

                const match = line.match(
                    /「(.*?)」|〔(.*?)〕/u
                );

                return match

                    ? (match[1] || match[2]).trim()

                    : '';
            }

            if (/^\s*[━─]+\s*$/u.test(line)) {
                return '';
            }

            return line.replace(
                /^\s*[│┃]\s*/u,
                ''
            );
        })

        .join('\n')

        .replace(/\n{3,}/g, '\n\n')

        .trim();
}

// =========================================
// UPTIME
// =========================================

function getUptime() {

    const s = Math.floor(
        (Date.now() - startedAt) / 1000
    );

    return `${Math.floor(s / 86400)} hari ` +
        `${Math.floor(s % 86400 / 3600)} jam ` +
        `${Math.floor(s % 3600 / 60)} menit ` +
        `${s % 60} detik`;
}

// =========================================
// NORMALISASI JID
// =========================================

function normalizeJid(id) {

    if (
        typeof id !== 'string' ||
        !id.includes('@')
    ) {
        return '';
    }

    return jidNormalizedUser(id);
}

// =========================================
// MENU UTAMA
// =========================================

function getMenu(name, isGroup, owner) {

    const section = (
        title,
        items
    ) => {

        return `*${title}*\n` +

            items.map(
                x => `• ${PREFIX}${x}`
            ).join('\n');
    };

    const parts = [

        `Halo, ${name}! 👋\n` +

        `Asisten AI siap membantu kamu.\n\n` +

        `*Status:* Online\n` +
        `*Versi:* ${VERSION}\n` +
        `*Akses:* ${owner ? 'Owner' : 'Anggota'}\n` +
        `*Chat:* ${isGroup ? 'Grup' : 'Pribadi'}`,

        section(
            '📋 MENU UMUM',
            [
                'menu',
                'help',
                'ping',
                'info',
                'rules',
                'time',
                'uptime',
                'status',
                'privacy'
            ]
        ),

        section(
            '🧠 ARTIFICIAL INTELLIGENCE',
            [
                'ai [pertanyaan]',
                'ai on',
                'ai off',
                'translate [bahasa]: [teks]',
                'reset'
            ]
        ),

        `*💬 SMART CHAT*\n` +
        `• Tag akun bot\n` +
        `• Reply pesan bot\n` +
        `• bot [pertanyaan]\n` +
        `• mako [pertanyaan]\n` +
        `• makoghoib [pertanyaan]`
    ];

    if (owner) {

        parts.push(

            section(
                '📅 JADWAL RAPAT',
                [
                    'rapat',
                    'listrapat',
                    'batalrapat [ID]'
                ]
            ) +

            '\nPengingat otomatis 60 menit.',

            section(
                '📢 PENGUMUMAN',
                [
                    'tagall [pesan]',
                    'tagadmin [pesan]'
                ]
            ) +

            `\nJeda tag: ${TAG_DELAY / 60000} menit.`,

            section(
                '🛡️ MODERASI',
                [
                    'hapus',
                    'del',
                    'delete',
                    'autodelete on/off',
                    'addword [kata]',
                    'delword [kata]',
                    'listword',
                    'antilink on/off',
                    'open',
                    'close'
                ]
            ),

            section(
                '⚙️ OWNER CONTROL',
                [
                    'owner',
                    'setname [nama]',
                    'setrules [aturan]',
                    'autoreply on/off',
                    'aistatus on/off',
                    'listgroup'
                ]
            )
        );
    }

    parts.push(

        `_Powered by Google Gemini_\n` +

        `_Pertanyaan AI diproses oleh Google Gemini._`
    );

    return parts.join('\n\n');
}

// =========================================
// IDENTITAS BOT PN & LID
// =========================================

async function getBotIds(
    sock,
    state,
    jid,
    candidates,
    isGroup
) {

    const ids = new Set(

        [
            sock.user?.id,
            sock.user?.lid,
            state.creds.me?.id,
            state.creds.me?.lid
        ]

            .map(normalizeJid)

            .filter(Boolean)
    );

    const matches = id =>
        ids.has(normalizeJid(id));

    if (
        !candidates.length ||
        candidates.some(matches)
    ) {

        return ids;
    }

    const mapping =
        sock.signalRepository?.lidMapping;

    for (const id of [...ids]) {

        try {

            let alternate;

            if (
                id.endsWith('@s.whatsapp.net')
            ) {

                alternate =
                    await mapping?.getLIDForPN(id);

            } else if (
                id.endsWith('@lid')
            ) {

                alternate =
                    await mapping?.getPNForLID(id);
            }

            const normalized =
                normalizeJid(alternate);

            if (normalized) {
                ids.add(normalized);
            }

        } catch {}
    }

    if (
        isGroup &&
        !candidates.some(matches)
    ) {

        try {

            const group =
                await sock.groupMetadata(jid);

            const member =
                group.participants.find(

                    p => [

                        p.id,
                        p.lid,
                        p.phoneNumber

                    ].some(matches)
                );

            if (member) {

                for (const id of [

                    member.id,
                    member.lid,
                    member.phoneNumber

                ]) {

                    const normalized =
                        normalizeJid(id);

                    if (normalized) {

                        ids.add(normalized);
                    }
                }
            }

        } catch {}
    }

    return ids;
}

// =========================================
// START WHATSAPP
// =========================================

async function startBot() {

    const { state, saveCreds } =
        await useMultiFileAuthState(
            './session'
        );

    const sock = makeWASocket({

        auth: state,

        logger: pino({
            level: 'silent'
        }),

        markOnlineOnConnect: false,

        syncFullHistory: false
    });

    sock.ev.on(
        'creds.update',
        saveCreds
    );

    let reconnectScheduled = false;

    let stopScheduler = null;

    let online = false;

    // =====================================
    // CONNECTION HANDLER
    // =====================================

    sock.ev.on(

        'connection.update',

        async ({
            connection,
            lastDisconnect,
            qr
        }) => {

            if (qr) {

                console.log(
                    'Scan QR WhatsApp:'
                );

                qrcode.generate(
                    qr,
                    { small: true }
                );
            }

            if (connection === 'open') {

                online = true;

                if (!stopScheduler) {

                    stopScheduler =
                        startMeetingScheduler(
                            sock,
                            () => settings.name
                        );
                }

                console.log(`
========================================
            MAKO GHOIB AI
========================================
STATUS      : ONLINE
VERSION     : ${VERSION}
SERVER      : ${SERVER}
OWNER       : ${config.ownerNumber}
ACCESS      : ALL GROUPS
SMART AI    : ACTIVE
MEETING     : ACTIVE
TAG ALL     : ACTIVE
AI MODEL    : ${model || 'Not configured'}
API KEY     : ${
    process.env.GEMINI_API_KEY
        ? 'CONFIGURED'
        : 'NOT CONFIGURED'
}
========================================
`);

                try {

                    const groups =
                        await sock
                            .groupFetchAllParticipating();

                    console.log(
                        'DAFTAR GRUP AKTIF:'
                    );

                    for (
                        const group of
                        Object.values(groups)
                    ) {

                        console.log(
                            '[AKTIF]',
                            group.subject,
                            group.id
                        );
                    }

                    console.log(
                        'TOTAL:',
                        Object.keys(groups).length
                    );

                } catch (err) {

                    console.error(
                        '[GROUP ERROR]',
                        err.name,
                        err.code || ''
                    );
                }
            }

            if (connection === 'close') {

                online = false;

                if (stopScheduler) {

                    stopScheduler();

                    stopScheduler = null;
                }

                const status =
                    lastDisconnect?.error
                        ?.output?.statusCode;

                console.log(
                    'Koneksi terputus:',
                    status
                );

                const stopReasons = [

                    DisconnectReason.loggedOut,

                    DisconnectReason.connectionReplaced,

                    DisconnectReason.badSession,

                    DisconnectReason.forbidden

                ].filter(
                    x => x !== undefined
                );

                if (
                    stopReasons.includes(status)
                ) {

                    console.log(
                        'Periksa sesi WhatsApp.'
                    );

                    return;
                }

                if (!reconnectScheduled) {

                    reconnectScheduled = true;

                    console.log(
                        'Mencoba reconnect...'
                    );

                    setTimeout(() => {

                        startBot().catch(
                            console.error
                        );

                    }, 5000);
                }
            }
        }
    );

    // =====================================
    // GROUP UPDATE
    // =====================================

    sock.ev.on(

        'group-participants.update',

        update => {

            console.log(

                '[GROUP UPDATE]',

                update.id,

                update.action
            );
        }
    );

    // =====================================
    // MESSAGE HANDLER
    // =====================================

    sock.ev.on(

        'messages.upsert',

        async ({ messages, type }) => {

            if (type !== 'notify') return;

            for (const msg of messages) {

                try {

                    const jid =
                        msg.key?.remoteJid;

                    if (
                        !msg.message ||
                        !jid ||
                        !msg.key.id
                    ) continue;

                    const isGroup =
                        jid.endsWith('@g.us');

                    const isPrivate =

                        jid.endsWith(
                            '@s.whatsapp.net'
                        ) ||

                        jid.endsWith('@lid');

                    if (

                        !isGroup &&

                        (
                            !isPrivate ||
                            !config.privateChat
                        )

                    ) continue;

                    // =========================
                    // FILTER PESAN LAMA
                    // =========================

                    const ts =
                        Number(
                            msg.messageTimestamp
                        );

                    if (

                        !Number.isFinite(ts) ||

                        Math.abs(
                            Date.now() / 1000 - ts
                        ) > 120

                    ) continue;

                    // =========================
                    // ANTI DUPLICATE
                    // =========================

                    cleanCache(
                        seenMessages,
                        300000,
                        5000
                    );

                    if (

                        !allowedNow(
                            seenMessages,
                            `${jid}:${msg.key.id}`,
                            300000
                        )

                    ) continue;

                    // =========================
                    // BACA PESAN
                    // =========================

                    let content = msg.message;

                    for (let i = 0; i < 5; i++) {

                        const inner =

                            content.ephemeralMessage
                                ?.message ||

                            content.documentWithCaptionMessage
                                ?.message ||

                            content.viewOnceMessage
                                ?.message ||

                            content.viewOnceMessageV2
                                ?.message;

                        if (!inner) break;

                        content = inner;
                    }

                    const text = (

                        content.conversation ||

                        content.extendedTextMessage
                            ?.text ||

                        content.imageMessage
                            ?.caption ||

                        content.videoMessage
                            ?.caption ||

                        content.documentMessage
                            ?.caption ||

                        ''

                    ).trim();

                    if (!text) continue;

                    const isCommand =
                        text.startsWith(PREFIX);

                    // Cegah bot membalas dirinya.

                    if (
                        msg.key.fromMe &&
                        !isCommand
                    ) continue;

                    // =========================
                    // OWNER SECURITY
                    // =========================

                    const owner =
                        await isOwner(sock, msg);

                    if (
                        msg.key.fromMe &&
                        !owner
                    ) continue;

                    const sender =

                        msg.key.fromMe

                            ? sock.user?.id

                            : isGroup

                                ? (
                                    msg.key.participantAlt ||
                                    msg.key.participant
                                )

                                : (
                                    msg.key.remoteJidAlt ||
                                    jid
                                );

                    if (!sender) continue;

                    const name =
                        msg.pushName || 'Teman';

                    const memoryId =

                        JSON.stringify([

                            normalizeJid(jid) || jid,

                            normalizeJid(sender) || sender
                        ]);

                    // =========================
                    // PARSING COMMAND
                    // =========================

                    const line =

                        isCommand

                            ? text
                                .slice(PREFIX.length)
                                .trim()

                            : '';

                    const command =

                        line
                            .split(/\s+/)[0]
                            .toLowerCase();

                    const args =

                        line
                            .slice(command.length)
                            .trim();

                    console.log(

                        '[MESSAGE]',

                        isGroup ? 'GROUP' : 'PRIVATE',

                        command || 'CHAT',

                        owner ? 'OWNER' : 'USER'
                    );

                    // =========================
                    // SEND MESSAGE
                    // =========================

                    const send = async (

                        body,

                        mentions = []

                    ) => {

                        await sock.sendMessage(

                            jid,

                            {
                                text: formatMessage(body)
                                    .slice(0, 12000),

                                ...(mentions.length

                                    ? { mentions }

                                    : {})
                            },

                            {
                                quoted: msg
                            }
                        );
                    };

                    const sendLegacy = body =>

                        send(cleanLegacy(body));

                    // =========================
                    // AUTO MODERATION
                    // =========================

                    if (

                        isGroup &&

                        await autoModeration({

                            sock,
                            msg,
                            jid,
                            text,
                            owner
                        })

                    ) continue;

                    cleanCache(
                        lastReply,
                        600000,
                        1000
                    );

                    // =========================
                    // PROTEKSI OWNER
                    // =========================

                    if (

                        isCommand &&

                        ownerCommands.has(command) &&

                        !owner

                    ) {

                        if (

                            allowedNow(

                                lastReply,

                                `denied:${memoryId}`,

                                60000
                            )
                        ) {

                            await send(`
🔒 *AKSES DITOLAK*

Perintah ini hanya tersedia untuk owner bot.

Gunakan .menu untuk melihat fitur publik.
`);
                        }

                        continue;
                    }

                    // =========================
                    // GOOGLE GEMINI AI
                    // =========================

                    const aiReply = async question => {

                        if (

                            !settings.aiEnabled ||

                            !config.aiEnabled ||

                            (
                                isGroup &&
                                !config.groupAI
                            )

                        ) {

                            await send(
                                '🧠 AI sedang dinonaktifkan.'
                            );

                            return;
                        }

                        if (!question.trim()) {

                            await send(
                                `Halo, ${name}! Ada yang bisa saya bantu?`
                            );

                            return;
                        }

                        if (
                            !process.env.GEMINI_API_KEY
                        ) {

                            await send(
                                'AI belum dikonfigurasi oleh owner.'
                            );

                            return;
                        }

                        try {

                            await sock.sendPresenceUpdate(

                                'composing',

                                jid
                            );

                        } catch {}

                        try {

                            const answer =

                                await askAI(

                                    memoryId,

                                    question
                                );

                            if (
                                !answer ||
                                !String(answer).trim()
                            ) {

                                await send(
                                    'Maaf, AI belum menghasilkan jawaban. Coba tanyakan kembali.'
                                );

                                return;
                            }

                            await send(answer);

                        } catch (err) {

                            console.error(

                                '[AI ERROR]',

                                err.name,

                                err.code || ''
                            );

                            await send(`
⚠️ *AI BELUM TERSEDIA*

Maaf, saya sedang mengalami kendala saat memproses pertanyaan.

Silakan coba kembali nanti.
`);

                        } finally {

                            try {

                                await sock
                                    .sendPresenceUpdate(

                                        'paused',

                                        jid
                                    );

                            } catch {}
                        }
                    };

                    // =========================
                    // SMART AI DETECTION
                    // =========================

                    const context =

                        content.extendedTextMessage
                            ?.contextInfo ||

                        content.imageMessage
                            ?.contextInfo ||

                        content.videoMessage
                            ?.contextInfo ||

                        content.documentMessage
                            ?.contextInfo ||

                        {};

                    const mentioned =

                        context.mentionedJid || [];

                    const quotedSender =

                        context.quotedMessage

                            ? context.participant

                            : null;

                    const candidates = [

                        ...mentioned,

                        quotedSender

                    ].filter(Boolean);

                    const botIds = await getBotIds(

                        sock,

                        state,

                        jid,

                        candidates,

                        isGroup
                    );

                    const matchesBot = id =>

                        botIds.has(
                            normalizeJid(id)
                        );

                    const isMentioned =

                        config.smartAI?.mention !== false &&

                        mentioned.some(matchesBot);

                    const isReplyBot =

                        config.smartAI?.reply !== false &&

                        Boolean(context.quotedMessage) &&

                        matchesBot(quotedSender);

                    const keywords =

                        config.smartAI?.keywords || [

                            'bot',

                            'mako',

                            'makoghoib'
                        ];

                    const firstWord =

                        text.toLowerCase()

                            .split(/[\s,:!?]+/)[0];

                    const isKeyword =

                        config.smartAI?.keyword !== false &&

                        keywords.includes(firstWord);

                    // =========================
                    // COMMAND VALIDATION
                    // =========================

                    const knownCommand =

                        isCommand &&

                        (

                            publicCommands.has(command) ||

                            ownerCommands.has(command)
                        );

                    if (
                        isCommand &&
                        !knownCommand &&
                        !isMentioned &&
                        !isReplyBot
                    ) {

                        if (isPrivate || owner) {

                            await send(
                                'Perintah tidak ditemukan.\nGunakan .menu.'
                            );
                        }

                        continue;
                    }

                    // =========================
                    // SMART AI GROUP
                    // =========================

                    if (

                        !knownCommand &&

                        isGroup &&

                        (

                            isMentioned ||

                            isReplyBot ||

                            isKeyword
                        )

                    ) {

                        console.log(

                            '[SMART AI]',

                            isMentioned

                                ? 'MENTION'

                                : isReplyBot

                                    ? 'REPLY'

                                    : 'KEYWORD'
                        );

                        const botNumbers =

                            new Set(

                                [...botIds].map(

                                    id => id

                                        .split('@')[0]

                                        .split(':')[0]
                                )
                            );

                        let question = text

                            .replace(

                                /@(\d+)/g,

                                (match, number) =>

                                    botNumbers.has(number)

                                        ? ''

                                        : match
                            )

                            .trim();

                        if (isKeyword) {

                            question = question

                                .replace(

                                    /^[^\s,:!?]+[\s,:!?]*/,

                                    ''
                                )

                                .trim();
                        }

                        if (!question) {

                            await send(

                                `Halo, ${name}! 👋\n\n` +

                                'Ada yang bisa saya bantu?'
                            );

                            continue;
                        }

                        await aiReply(question);

                        continue;
                    }

                    // =========================
                    // SMART AI PRIVATE
                    // =========================

                    if (!knownCommand) {

                        if (

                            isPrivate &&

                            (

                                privateAI.has(memoryId) ||

                                config.smartAI
                                    ?.privateAutoAI === true ||

                                isKeyword ||

                                isMentioned ||

                                isReplyBot
                            )

                        ) {

                            let question = text;

                            if (isKeyword) {

                                question = question

                                    .replace(

                                        /^[^\s,:!?]+[\s,:!?]*/,

                                        ''
                                    )

                                    .trim();
                            }

                            await aiReply(question);

                            continue;
                        }

                        // =====================
                        // WELCOME PRIVATE
                        // =====================

                        if (

                            isPrivate &&

                            settings.autoReply &&

                            allowedNow(

                                lastReply,

                                `welcome:${memoryId}`,

                                300000
                            )

                        ) {

                            await send(`
👋 Halo, ${name}!

Saya adalah *${settings.name}*, asisten AI yang siap membantu kamu.

*Mulai percakapan*

• .ai [pertanyaan]
• .ai on — AI otomatis
• .menu — Daftar fitur
• .privacy — Informasi privasi

_Powered by Google Gemini_
`);
                        }

                        continue;
                    }

                    // =========================
                    // MEETING SCHEDULER
                    // =========================

                    if (
                        meetingCommands.has(command)
                    ) {

                        await handleMeeting({

                            sock,

                            msg,

                            jid,

                            isGroup,

                            owner,

                            command,

                            args,

                            send: sendLegacy
                        });

                        continue;
                    }

                    // =========================
                    // MODERATION SYSTEM
                    // =========================

                    if (
                        moderationCommands.has(command)
                    ) {

                        if (!owner) continue;

                        const handled =

                            await handleModeration({

                                sock,

                                msg,

                                jid,

                                isGroup,

                                content,

                                command,

                                args,

                                send: sendLegacy
                            });

                        if (handled) continue;
                    }

                    // =========================
                    // COMMAND HANDLER
                    // =========================

                    switch (command) {

                        case 'menu':
                        case 'help':

                            await send(

                                getMenu(

                                    name,

                                    isGroup,

                                    owner
                                )
                            );

                            break;

                        // =====================
                        // PING
                        // =====================

                        case 'ping':

                            await send(`
🏓 *PONG!*

Status: Online
Versi: ${VERSION}
Server: ${SERVER}
Smart AI: Aktif
`);

                            break;

                        // =====================
                        // TAG ALL & TAG ADMIN
                        // =====================

                        case 'tagall':
                        case 'tagadmin': {

                            if (
                                !owner ||
                                !isGroup
                            ) {

                                await send(
                                    'Perintah khusus owner di grup.'
                                );

                                break;
                            }

                            const p =

                                await groupPermissions(

                                    sock,

                                    jid,

                                    msg
                                );

                            if (

                                !p.senderAdmin ||

                                !p.botAdmin

                            ) {

                                await send(
                                    'Owner dan bot harus menjadi admin grup.'
                                );

                                break;
                            }

                            cleanCache(

                                tagCooldown,

                                TAG_DELAY,

                                1000
                            );

                            const remaining =

                                TAG_DELAY -

                                (

                                    Date.now() -

                                    (tagCooldown.get(jid) || 0)
                                );

                            if (remaining > 0) {

                                const seconds =

                                    Math.ceil(
                                        remaining / 1000
                                    );

                                await send(`
⏳ *JEDA PENGUMUMAN*

Silakan gunakan kembali dalam ${Math.floor(seconds / 60)} menit ${seconds % 60} detik.
`);

                                break;
                            }

                            const members =

                                command === 'tagadmin'

                                    ? p.group.participants
                                        .filter(isAdmin)

                                    : p.group.participants;

                            const ids = [

                                ...new Set(

                                    members

                                        .map(m => m.id)

                                        .filter(

                                            id =>

                                                typeof id === 'string' &&

                                                id.includes('@')
                                        )
                                )
                            ];

                            if (!ids.length) {

                                await send(
                                    'Tidak ada anggota yang dapat ditandai.'
                                );

                                break;
                            }

                            tagCooldown.set(

                                jid,

                                Date.now()
                            );

                            const heading =

                                command === 'tagadmin'

                                    ? 'PENGUMUMAN ADMIN'

                                    : 'PENGUMUMAN GRUP';

                            const mentionsText =

                                ids.map(

                                    id => '@' +

                                        id

                                            .split('@')[0]

                                            .split(':')[0]

                                ).join(' ');

                            await send(`
📢 *${heading}*

*Grup:* ${p.group.subject}
*Anggota:* ${ids.length}

${args.slice(0, 1000) || 'Mohon perhatian semuanya!'}

${mentionsText}

_Terima kasih atas perhatiannya._
`, ids);

                            break;
                        }

                        // =====================
                        // AI COMMAND
                        // =====================

                        case 'ai': {

                            const mode =

                                args.toLowerCase();

                            if (mode === 'on') {

                                if (

                                    !isPrivate ||

                                    msg.key.fromMe

                                ) {

                                    await send(
                                        'Mode otomatis hanya tersedia di chat pribadi pengguna.'
                                    );

                                    break;
                                }

                                if (

                                    !settings.aiEnabled ||

                                    !config.aiEnabled ||

                                    !process.env.GEMINI_API_KEY

                                ) {

                                    await send(
                                        'AI belum tersedia.'
                                    );

                                    break;
                                }

                                if (

                                    privateAI.size >= 1000 &&

                                    !privateAI.has(memoryId)

                                ) {

                                    await send(
                                        'Kapasitas AI otomatis sedang penuh.'
                                    );

                                    break;
                                }

                                privateAI.add(memoryId);

                                await send(`
🧠 *AI OTOMATIS AKTIF*

Sekarang kamu bisa mengobrol tanpa menggunakan prefix.

Ketik .ai off untuk berhenti.

_Pertanyaan diproses oleh Gemini._
`);

                            } else if (mode === 'off') {

                                privateAI.delete(memoryId);

                                await send(
                                    '✅ AI otomatis dinonaktifkan.'
                                );

                            } else if (!args) {

                                await send(`
🧠 *ASISTEN AI*

Contoh:
.ai Jelaskan apa itu Python

Kamu juga bisa men-tag bot atau membalas pesan bot.
`);

                            } else {

                                await aiReply(args);
                            }

                            break;
                        }

                        // =====================
                        // TRANSLATE
                        // =====================

                        case 'translate':

                            if (!args.includes(':')) {

                                await send(`
🌐 *PENERJEMAH*

Format:
.translate bahasa: teks

Contoh:
.translate Inggris: Selamat pagi
`);

                                break;
                            }

                            await aiReply(

                                'Terjemahkan teks berikut ' +

                                'sesuai bahasa tujuan: ' +

                                args
                            );

                            break;

                        // =====================
                        // RESET MEMORY
                        // =====================

                        case 'reset':

                            await send(

                                resetMemory(memoryId)

                                    ? '✅ Memori AI lokal berhasil direset.'

                                    : 'AI masih memproses. Coba kembali nanti.'
                            );

                            break;

                        // =====================
                        // INFORMATION
                        // =====================

                        case 'info': {

                            if (isGroup) {

                                const group =

                                    await sock
                                        .groupMetadata(jid);

                                await send(`
📋 *INFORMASI GRUP*

Nama: ${group.subject}
Anggota: ${group.participants.length}
Akses bot: Publik
Smart AI: Aktif
`);

                            } else {

                                await send(`
📋 *INFORMASI BOT*

Nama: ${settings.name}
Versi: ${VERSION}
Server: ${SERVER}
AI: Google Gemini
Status: Online
`);
                            }

                            break;
                        }

                        // =====================
                        // RULES
                        // =====================

                        case 'rules':

                            await send(

                                '📜 *PERATURAN GRUP*\n\n' +

                                (

                                    settings.rules[jid] ||

                                    config.defaultRules
                                )
                            );

                            break;

                        // =====================
                        // TIME
                        // =====================

                        case 'time':

                            await send(

                                '🕒 *WAKTU INDONESIA*\n\n' +

                                new Date()
                                    .toLocaleString(

                                        'id-ID',

                                        {

                                            timeZone:

                                                config.timezone ||

                                                'Asia/Jakarta'
                                        }
                                    )
                            );

                            break;

                        // =====================
                        // UPTIME
                        // =====================

                        case 'uptime':

                            await send(

                                '⏱️ *WAKTU AKTIF*\n\n' +

                                getUptime()
                            );

                            break;

                        // =====================
                        // STATUS
                        // =====================

                        case 'status':

                            await send(`
📊 *STATUS SISTEM*

Versi: ${VERSION}
WhatsApp: ${online ? 'Online' : 'Offline'}
Server: ${SERVER}
AI: ${settings.aiEnabled && config.aiEnabled ? 'Aktif' : 'Nonaktif'}
Model: ${model || 'Belum tersedia'}
Akses: Semua grup
Scheduler: ${stopScheduler ? 'Aktif' : 'Nonaktif'}
Auto reply: ${settings.autoReply ? 'Aktif' : 'Nonaktif'}

*Uptime*
${getUptime()}
`);

                            break;

                        // =====================
                        // PRIVACY
                        // =====================

                        case 'privacy':

                            await send(`
🔐 *PRIVASI PENGGUNA*

Pertanyaan AI diproses oleh Google Gemini.

Memori percakapan disimpan sementara dan dipisahkan untuk setiap pengguna serta chat.

Moderasi kata dilakukan secara lokal.

Jangan mengirim password, OTP, API Key, atau informasi rahasia.

.reset — Reset memori lokal.
.ai off — Hentikan AI otomatis.
`);

                            break;

                        // =====================
                        // OWNER
                        // =====================

                        case 'owner':

                            await send(`
👑 *OWNER INFORMATION*

Nama: ${config.owner}
Nomor: +${config.ownerNumber}
Akses: Administrator bot
`);

                            break;

                        // =====================
                        // SET NAME
                        // =====================

                        case 'setname':

                            if (

                                !args ||

                                args.length > 60 ||

                                /[\r\n]/.test(args)

                            ) {

                                await send(
                                    'Contoh: .setname MAKO GHOIB AI'
                                );

                                break;
                            }

                            settings.name = args;

                            saveSettings();

                            await send(`
✅ *NAMA DIPERBARUI*

Nama menu sekarang:
${settings.name}
`);

                            break;

                        // =====================
                        // SET RULES
                        // =====================

                        case 'setrules': {

                            if (

                                !isGroup ||

                                !args ||

                                args.length > 2000

                            ) {

                                await send(
                                    'Contoh: .setrules Sopan | Dilarang spam'
                                );

                                break;
                            }

                            const p =

                                await groupPermissions(

                                    sock,

                                    jid,

                                    msg
                                );

                            if (!p.senderAdmin) {

                                await send(
                                    'Owner harus menjadi admin grup.'
                                );

                                break;
                            }

                            settings.rules[jid] =

                                args.replace(

                                    /\|/g,

                                    '\n'
                                );

                            saveSettings();

                            await send(
                                '✅ Peraturan grup berhasil diperbarui.'
                            );

                            break;
                        }

                        // =====================
                        // GLOBAL SETTINGS
                        // =====================

                        case 'autoreply':
                        case 'aistatus': {

                            const mode =

                                args.toLowerCase();

                            if (

                                !['on', 'off']
                                    .includes(mode)

                            ) {

                                await send(
                                    `Gunakan ${PREFIX}${command} on/off`
                                );

                                break;
                            }

                            if (
                                command === 'aistatus'
                            ) {

                                if (

                                    mode === 'on' &&

                                    !config.aiEnabled

                                ) {

                                    await send(
                                        'Aktifkan aiEnabled pada config.js terlebih dahulu.'
                                    );

                                    break;
                                }

                                settings.aiEnabled =

                                    mode === 'on';

                                if (!settings.aiEnabled) {

                                    privateAI.clear();
                                }

                            } else {

                                settings.autoReply =

                                    mode === 'on';
                            }

                            saveSettings();

                            await send(

                                '✅ *PENGATURAN DIPERBARUI*\n\n' +

                                (

                                    command === 'aistatus'

                                        ? 'AI Global'

                                        : 'Auto Reply'
                                ) +

                                ': ' +

                                (

                                    mode === 'on'

                                        ? 'Aktif'

                                        : 'Nonaktif'
                                )
                            );

                            break;
                        }

                        // =====================
                        // LIST GROUP
                        // =====================

                        case 'listgroup': {

                            if (!isPrivate) {

                                await send(
                                    'Gunakan .listgroup di chat pribadi.'
                                );

                                break;
                            }

                            const groups =

                                Object.values(

                                    await sock
                                        .groupFetchAllParticipating()
                                );

                            await send(

                                '📋 *DAFTAR GRUP*\n\n' +

                                `Total: ${groups.length}\n\n` +

                                groups.map(

                                    (g, i) =>

                                        `${i + 1}. *${g.subject}*\n` +

                                        `${g.id}`

                                ).join('\n\n')
                            );

                            break;
                        }
                    }

                } catch (err) {

                    console.error(

                        '[MESSAGE ERROR]',

                        err.name,

                        err.code || ''
                    );
                }
            }
        }
    );
}

// =========================================
// START PROGRAM
// =========================================

startBot().catch(console.error);
