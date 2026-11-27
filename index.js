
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
    model,
    imageModel,
    resetMemory,
    getUsage,
    hasKey
} from './ai.js';

import {
    assistantCommands,
    mediaMenu,
    getContext,
    hasMedia,
    runAssistant
} from './assistant.js';

process.umask(0o077);

// ==========================================
// MAKO GHOIB AI V5.0
// MULTIMEDIA EDITION
// ==========================================

const VERSION = '5.0';

const PREFIX = config.prefix || '.';

const SERVER = process.platform === 'win32'

    ? 'Windows'

    : process.platform === 'linux'

        ? 'Linux'

        : process.platform;

const TAG_DELAY =
    config.tagCooldown || 300000;

const startedAt = Date.now();

const seenMessages = new Map();
const lastReply = new Map();
const tagCooldown = new Map();
const privateAI = new Set();

// ==========================================
// DATABASE SETTINGS
// ==========================================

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

    aiEnabled: config.aiEnabled,

    autoReply: config.autoReply,

    rules: {}
};

try {

    settings = {

        ...settings,

        ...JSON.parse(

            fs.readFileSync(
                SETTINGS_FILE,
                'utf8'
            )
        )
    };

} catch (err) {

    if (err.code !== 'ENOENT') {
        throw err;
    }
}

if (

    !settings.rules ||

    typeof settings.rules !== 'object' ||

    Array.isArray(settings.rules)
) {

    settings.rules = {};
}

function saveSettings() {

    fs.writeFileSync(

        TEMP_FILE,

        JSON.stringify(
            settings,
            null,
            2
        ),

        {
            mode: 0o600
        }
    );

    fs.renameSync(
        TEMP_FILE,
        SETTINGS_FILE
    );
}

// ==========================================
// PUBLIC COMMANDS
// ==========================================

const publicCommands = new Set([

    ...assistantCommands,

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

// ==========================================
// OWNER COMMANDS
// ==========================================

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
    'tagadmin',
    'quota'
]);

// ==========================================
// CACHE SYSTEM
// ==========================================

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

        now - (map.get(key) || 0)

        < delay
    ) {

        return false;
    }

    map.set(key, now);

    return true;
}

// ==========================================
// FORMAT PESAN
// ==========================================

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

            if (
                /^\s*[━─]+\s*$/u.test(line)
            ) {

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

// ==========================================
// UPTIME
// ==========================================

function getUptime() {

    const s = Math.floor(

        (Date.now() - startedAt) / 1000
    );

    return `${Math.floor(s / 86400)} hari ` +

        `${Math.floor(s % 86400 / 3600)} jam ` +

        `${Math.floor(s % 3600 / 60)} menit ` +

        `${s % 60} detik`;
}

function status(value) {

    return value

        ? 'Aktif'

        : 'Nonaktif';
}

// ==========================================
// MENU SYSTEM
// ==========================================

function getMenu(name, isGroup, owner) {

    const section = (title, items) =>

        `*${title}*\n` +

        items.map(

            item =>
                `• ${PREFIX}${item}`

        ).join('\n');

    const parts = [

        `Halo, ${name}! 👋\n\n` +

        'Selamat datang di Multimedia AI Assistant.\n\n' +

        `*Versi:* ${VERSION}\n` +

        `*Status:* Online\n` +

        `*Akses:* ${owner ? 'Owner' : 'Anggota'}\n` +

        `*Chat:* ${isGroup ? 'Grup' : 'Pribadi'}`,

        section(

            '🧠 ASISTEN AI',

            [
                'ai [pertanyaan]',
                'ai on',
                'ai off',
                'translate [bahasa]: [teks]',
                'reset'
            ]
        ),

        section(

            '🎨 MULTIMEDIA',

            [
                'media',
                'gambar [kata kunci]',
                'buatgambar [deskripsi]',
                'cari [informasi]',
                'video [kata kunci]',
                'pdf [isi dokumen]'
            ]
        ) +

        '\nTag bot untuk menganalisis foto, PDF, audio atau video.',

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

        `*💬 SMART CHAT*\n` +

        '• Tag akun bot\n' +

        '• Reply pesan bot\n' +

        '• bot [pertanyaan]\n' +

        '• mako [pertanyaan]\n' +

        '• makoghoib [pertanyaan]'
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

            '\nPengingat otomatis 60 menit sebelum rapat.',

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
                    'listgroup',
                    'quota'
                ]
            )
        );
    }

    parts.push(

        '_Powered by Google Gemini & Brave Search._'
    );

    return parts.join('\n\n');
}

// ==========================================
// NORMALISASI IDENTITAS WHATSAPP
// ==========================================

function normalize(id) {

    if (

        typeof id !== 'string' ||

        !id.includes('@')
    ) {

        return '';
    }

    return jidNormalizedUser(id);
}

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

            .map(normalize)

            .filter(Boolean)
    );

    const matches = id =>

        ids.has(normalize(id));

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

            const normal = normalize(alternate);

            if (normal) {

                ids.add(normal);
            }

        } catch {}
    }

    const hasPN = [...ids].some(

        id => id.endsWith('@s.whatsapp.net')
    );

    const hasLID = [...ids].some(

        id => id.endsWith('@lid')
    );

    if (

        isGroup &&

        !candidates.some(matches) &&

        (!hasPN || !hasLID)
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

                    const normal = normalize(id);

                    if (normal) {

                        ids.add(normal);
                    }
                }
            }

        } catch {}
    }

    return ids;
}

// ==========================================
// BACA PESAN
// ==========================================

function unwrap(content) {

    for (let i = 0; i < 5; i++) {

        if (!content) return null;

        // Jangan mengakses media sekali lihat.

        if (

            content.viewOnceMessage ||

            content.viewOnceMessageV2 ||

            content.viewOnceMessageV2Extension
        ) {

            return null;
        }

        const inner =

            content.ephemeralMessage?.message ||

            content.documentWithCaptionMessage
                ?.message;

        if (!inner) break;

        content = inner;
    }

    return content;
}

function readText(content) {

    return (

        content.conversation ||

        content.extendedTextMessage?.text ||

        content.imageMessage?.caption ||

        content.videoMessage?.caption ||

        content.documentMessage?.caption ||

        ''

    ).trim();
}

function cleanQuestion(
    text,
    botIds,
    isKeyword
) {

    const numbers = new Set(

        [...botIds].map(

            id =>
                id.split('@')[0].split(':')[0]
        )
    );

    let question = text.replace(

        /@(\d+)/g,

        (match, number) =>

            numbers.has(number)

                ? ''

                : match
    ).trim();

    if (isKeyword) {

        question = question.replace(

            /^[^\s,:!?]+[\s,:!?]*/,

            ''
        ).trim();
    }

    return question;
}

// ==========================================
// START WHATSAPP BOT
// ==========================================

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

    // ======================================
    // CONNECTION HANDLER
    // ======================================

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

                    {
                        small: true
                    }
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
          MAKO GHOIB AI V${VERSION}
          MULTIMEDIA EDITION
========================================
STATUS       : ONLINE
SERVER       : ${SERVER}
GROUP ACCESS : ALL GROUPS
AI MODEL     : ${model}
GEMINI KEY   : ${hasKey(process.env.GEMINI_API_KEY) ? 'CONFIGURED' : 'NOT CONFIGURED'}
BRAVE SEARCH : ${hasKey(process.env.BRAVE_API_KEY) ? 'READY' : 'NOT CONFIGURED'}
IMAGE AI     : ${process.env.ENABLE_IMAGE_GENERATION === 'true' ? 'ENABLED' : 'DISABLED'}
IMAGE MODEL  : ${imageModel}
MULTIMEDIA   : READY
PDF CREATOR  : READY
MEETING      : ACTIVE
SECURITY     : ACTIVE
========================================
`);

                try {

                    const groups =

                        await sock
                            .groupFetchAllParticipating();

                    console.log(

                        'TOTAL GRUP:',

                        Object.keys(groups).length
                    );

                    for (

                        const group of
                        Object.values(groups)
                    ) {

                        console.log(

                            '[GROUP]',

                            group.subject
                        );
                    }

                } catch (err) {

                    console.error(

                        '[GROUP ERROR]',

                        err.name
                    );
                }
            }

            if (connection === 'close') {

                online = false;

                if (stopScheduler) {

                    stopScheduler();

                    stopScheduler = null;
                }

                const code =

                    lastDisconnect?.error
                        ?.output?.statusCode;

                console.log(

                    '[DISCONNECTED]',

                    code
                );

                const stopReasons = [

                    DisconnectReason.loggedOut,

                    DisconnectReason.connectionReplaced,

                    DisconnectReason.badSession,

                    DisconnectReason.forbidden

                ].filter(

                    value =>
                        value !== undefined
                );

                if (stopReasons.includes(code)) {

                    console.log(
                        'Periksa sesi WhatsApp.'
                    );

                    return;
                }

                if (!reconnectScheduled) {

                    reconnectScheduled = true;

                    setTimeout(() => {

                        startBot().catch(
                            console.error
                        );

                    }, 5000);
                }
            }
        }
    );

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

    // ======================================
    // MESSAGE HANDLER
    // ======================================

    sock.ev.on(

        'messages.upsert',

        async ({ messages, type }) => {

            if (
                type !== 'notify' ||
                !online
            ) return;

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

                        jid.endsWith('@s.whatsapp.net') ||

                        jid.endsWith('@lid');

                    if (

                        !isGroup &&

                        (
                            !isPrivate ||
                            !config.privateChat
                        )
                    ) continue;

                    // ==========================
                    // FILTER PESAN LAMA
                    // ==========================

                    const timestamp =
                        Number(msg.messageTimestamp);

                    if (

                        !Number.isFinite(timestamp) ||

                        Math.abs(

                            Date.now() / 1000 -

                            timestamp
                        ) > 120

                    ) continue;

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

                    // ==========================
                    // PESAN DAN MEDIA
                    // ==========================

                    const content =
                        unwrap(msg.message);

                    if (!content) continue;

                    const text =
                        readText(content);

                    const directMedia =
                        hasMedia(content);

                    if (
                        !text &&
                        !directMedia
                    ) continue;

                    const isCommand =
                        text.startsWith(PREFIX);

                    // Jangan membalas pesan bot sendiri.

                    if (

                        msg.key.fromMe &&

                        !isCommand

                    ) continue;

                    // ==========================
                    // OWNER SECURITY
                    // ==========================

                    const owner =
                        await isOwner(sock, msg);

                    if (

                        msg.key.fromMe &&

                        !owner

                    ) continue;

                    const senderAliases =

                        msg.key.fromMe

                            ? [

                                sock.user?.id,

                                sock.user?.lid

                            ]

                            : isGroup

                                ? [

                                    msg.key.participantAlt,

                                    msg.key.participant

                                ]

                                : [

                                    msg.key.remoteJidAlt,

                                    jid
                                ];

                    const sender =

                        senderAliases.find(Boolean);

                    if (!sender) continue;

                    const memoryId = JSON.stringify([

                        jid,

                        normalize(sender) || sender
                    ]);

                    const name =
                        msg.pushName || 'Teman';

                    const commandLine =

                        isCommand

                            ? text
                                .slice(PREFIX.length)
                                .trim()

                            : '';

                    const command =

                        commandLine
                            .split(/\s+/)[0]
                            .toLowerCase();

                    const args =

                        commandLine
                            .slice(command.length)
                            .trim();

                    console.log(

                        '[MESSAGE]',

                        isGroup ? 'GROUP' : 'PRIVATE',

                        command || 'CHAT',

                        owner ? 'OWNER' : 'USER'
                    );

                    // ==========================
                    // SEND TEXT & MEDIA
                    // ==========================

                    const send = async (

                        body,

                        mentions = []

                    ) => {

                        await sock.sendMessage(

                            jid,

                            {

                                text:

                                    formatMessage(body)

                                        .slice(

                                            0,

                                            mentions.length

                                                ? 60000

                                                : 16000
                                        ),

                                linkPreview: null,

                                ...(mentions.length

                                    ? { mentions }

                                    : {})
                            },

                            {
                                quoted: msg
                            }
                        );
                    };

                    const sendPayload =
                        async payload => {

                            await sock.sendMessage(

                                jid,

                                {

                                    ...payload,

                                    caption:

                                        formatMessage(

                                            payload.caption ||

                                            ''
                                        ).slice(0, 3000)
                                },

                                {
                                    quoted: msg
                                }
                            );
                        };

                    const sendLegacy = body =>

                        send(
                            cleanLegacy(body)
                        );

                    // ==========================
                    // AUTO MODERATION
                    // ==========================

                    if (

                        isGroup &&

                        text &&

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

                    // ==========================
                    // OWNER PROTECTION
                    // ==========================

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

                            await send(

                                '🔒 *AKSES DITOLAK*\n\n' +

                                'Perintah ini khusus owner bot.'
                            );
                        }

                        continue;
                    }

                    // ==========================
                    // MENTION & REPLY DETECTION
                    // ==========================

                    const context =
                        getContext(content);

                    const mentioned =
                        context.mentionedJid || [];

                    const quotedSender =

                        context.quotedMessage

                            ? context.participant

                            : null;

                    const botIds =
                        await getBotIds(

                            sock,
                            state,
                            jid,

                            [

                                ...mentioned,

                                quotedSender

                            ].filter(Boolean),

                            isGroup
                        );

                    const matchesBot = id =>

                        botIds.has(
                            normalize(id)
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

                    // ==========================
                    // COMMAND VALIDATION
                    // ==========================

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

                        if (owner || isPrivate) {

                            await send(

                                'Perintah tidak ditemukan.\n' +

                                `Gunakan ${PREFIX}menu.`
                            );
                        }

                        continue;
                    }

                    // ==========================
                    // MULTIMEDIA AI INTERFACE
                    // ==========================

                    const assistant = async (

                        question,

                        forced
                    ) => {

                        if (

                            !settings.aiEnabled ||

                            !config.aiEnabled ||

                            (
                                isGroup &&
                                !config.groupAI
                            )
                        ) {

                            await send(

                                '🧠 Asisten AI sedang dinonaktifkan.'
                            );

                            return;
                        }

                        await runAssistant({

                            sock,

                            jid,

                            memoryId,

                            question,

                            forced,

                            content,

                            context,

                            owner,

                            isGroup,

                            senderAliases,

                            botIds,

                            send,

                            sendPayload
                        });
                    };

                    // ==========================
                    // SMART AI GROUP
                    // ==========================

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

                        const question =
                            cleanQuestion(

                                text,

                                botIds,

                                isKeyword
                            );

                        await assistant(question);

                        continue;
                    }

                    // ==========================
                    // SMART AI PRIVATE
                    // ==========================

                    if (!knownCommand) {

                        if (

                            isPrivate &&

                            (

                                privateAI.has(memoryId) ||

                                config.smartAI
                                    ?.privateAutoAI === true ||

                                isMentioned ||

                                isReplyBot ||

                                isKeyword
                            )
                        ) {

                            await assistant(

                                cleanQuestion(

                                    text,

                                    botIds,

                                    isKeyword
                                )
                            );

                            continue;
                        }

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
Halo, ${name}! 👋

Saya adalah asisten AI multimedia.

Saya bisa membantu:

• Menjawab pertanyaan
• Mencari gambar
• Mencari informasi internet
• Membuat dokumen PDF
• Menganalisis foto dan audio

.ai on — Aktifkan obrolan otomatis
.media — Panduan multimedia
.menu — Semua fitur
.privacy — Informasi privasi

_Pertanyaan dan lampiran AI diproses oleh layanan eksternal._
`);
                        }

                        continue;
                    }

                    // ==========================
                    // MEETING SCHEDULER
                    // ==========================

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

                    // ==========================
                    // MODERATION SYSTEM
                    // ==========================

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

                    // ==========================
                    // MULTIMEDIA COMMANDS
                    // ==========================

                    if (
                        assistantCommands.has(command)
                    ) {

                        if (command === 'media') {

                            await send(mediaMenu());

                            continue;
                        }

                        const routes = {

                            gambar: 'image',

                            buatgambar: 'generate',

                            cari: 'web',

                            video: 'video',

                            pdf: 'pdf'
                        };

                        await assistant(

                            args,

                            routes[command]
                        );

                        continue;
                    }

                    // ==========================
                    // MAIN COMMANDS
                    // ==========================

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

                        case 'ping':

                            await send(`
🏓 *PONG*

Status: Online
Versi: ${VERSION}
Server: ${SERVER}
`);

                            break;

                        // ======================
                        // AI CHAT
                        // ======================

                        case 'ai': {

                            const mode =
                                args.toLowerCase();

                            if (mode === 'on') {

                                if (

                                    !isPrivate ||

                                    msg.key.fromMe
                                ) {

                                    await send(

                                        'Mode AI otomatis khusus chat pribadi pengguna.'
                                    );

                                    break;
                                }

                                if (

                                    !settings.aiEnabled ||

                                    !config.aiEnabled ||

                                    !hasKey(
                                        process.env.GEMINI_API_KEY
                                    )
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

Sekarang kamu bisa mengirim pesan biasa tanpa perintah.

Kirim pertanyaan, foto, PDF atau audio untuk dianalisis.

Data yang diminta untuk dianalisis diproses Gemini.

Gunakan .ai off untuk berhenti.
`);

                            } else if (
                                mode === 'off'
                            ) {

                                privateAI.delete(memoryId);

                                await send(

                                    '✅ AI otomatis dinonaktifkan.'
                                );

                            } else if (

                                !args &&

                                !directMedia &&

                                !hasMedia(
                                    context.quotedMessage
                                )

                            ) {

                                await send(`

🧠 *ASISTEN AI*

Contoh:
.ai Jelaskan apa itu Python

Kamu juga bisa men-tag atau reply bot.

Gunakan .media untuk melihat kemampuan multimedia.
`);

                            } else {

                                await assistant(args);
                            }

                            break;
                        }

                        // ======================
                        // TRANSLATE
                        // ======================

                        case 'translate':

                            if (!args.includes(':')) {

                                await send(

                                    'Contoh:\n' +

                                    '.translate Inggris: Selamat pagi'
                                );

                                break;
                            }

                            await assistant(

                                'Terjemahkan sesuai bahasa tujuan: ' +

                                args,

                                'chat'
                            );

                            break;

                        case 'reset':

                            await send(

                                resetMemory(memoryId)

                                    ? '✅ Memori AI lokal telah direset.'

                                    : '⏳ AI masih memproses permintaan.'
                            );

                            break;

                        // ======================
                        // TAG ALL & TAG ADMIN
                        // ======================

                        case 'tagall':

                        case 'tagadmin': {

                            if (!owner || !isGroup) {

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

                                const s = Math.ceil(

                                    remaining / 1000
                                );

                                await send(

                                    '⏳ *JEDA PENGUMUMAN*\n\n' +

                                    `Coba lagi dalam ${Math.floor(s / 60)} menit ${s % 60} detik.`
                                );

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

                                        .map(
                                            m => m.id
                                        )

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

                                    id =>

                                        '@' +

                                        id.split('@')[0]
                                            .split(':')[0]

                                ).join(' ');

                            await send(`
📢 *${heading}*

*Grup:* ${p.group.subject}
*Total:* ${ids.length} anggota

${args.slice(0, 1000) || 'Mohon perhatian semuanya!'}

${mentionsText}

_Terima kasih atas perhatiannya._
`, ids);

                            break;
                        }

                        // ======================
                        // BOT & GROUP INFORMATION
                        // ======================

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
Multimedia: Tersedia
`);

                            } else {

                                await send(`
📋 *INFORMASI BOT*

Nama: ${settings.name}
Versi: ${VERSION}
Server: ${SERVER}
AI: Google Gemini
Pencarian: Brave Search
`);
                            }

                            break;
                        }

                        case 'rules':

                            await send(

                                '📜 *PERATURAN GRUP*\n\n' +

                                (

                                    settings.rules[jid] ||

                                    config.defaultRules
                                )
                            );

                            break;

                        case 'time':

                            await send(

                                '🕒 *WAKTU INDONESIA*\n\n' +

                                new Date().toLocaleString(

                                    'id-ID',

                                    {

                                        timeZone:

                                            config.timezone ||

                                            'Asia/Jakarta'
                                    }
                                )
                            );

                            break;

                        case 'uptime':

                            await send(

                                '⏱️ *WAKTU AKTIF*\n\n' +

                                getUptime()
                            );

                            break;

                        // ======================
                        // SYSTEM STATUS
                        // ======================

                        case 'status':

                            await send(`
📊 *STATUS SISTEM*

Versi: ${VERSION}
WhatsApp: ${online ? 'Online' : 'Offline'}
Server: ${SERVER}

*Layanan AI*

Gemini: ${status(
    settings.aiEnabled &&
    config.aiEnabled &&
    hasKey(process.env.GEMINI_API_KEY)
)}
Model: ${model}

Brave Search: ${status(
    hasKey(process.env.BRAVE_API_KEY)
)}

Gambar AI: ${status(
    process.env.ENABLE_IMAGE_GENERATION === 'true'
)}

PDF Creator: Tersedia

*Layanan Grup*

Meeting: ${status(Boolean(stopScheduler))}
Auto Reply: ${status(settings.autoReply)}
Akses: Semua grup

*Uptime*
${getUptime()}
`);

                            break;

                        // ======================
                        // API QUOTA
                        // ======================

                        case 'quota': {

                            const usage = getUsage();

                            await send(`
📈 *PENGGUNAAN API*

Tanggal: ${usage.used.date}

Gemini:
${usage.used.ai} / ${usage.limits.ai} permintaan

Brave Search:
${usage.used.search} / ${usage.limits.search} pencarian

Gambar AI:
${usage.used.image} / ${usage.limits.image} permintaan

Penghitung direset setiap pergantian hari WIB.

_Batas lokal bukan saldo atau kuota resmi provider._
`);

                            break;
                        }

                        // ======================
                        // PRIVACY
                        // ======================

                        case 'privacy':

                            await send(`
🔐 *PRIVASI PENGGUNA*

Pertanyaan dan lampiran yang diminta untuk dianalisis dikirim ke Google Gemini.

Kata kunci pencarian dikirim ke Brave Search.

Konteks AI disimpan sementara dalam RAM dan dipisahkan per pengguna serta chat.

File media diproses sementara dalam memori aplikasi.

Bot tidak menganalisis seluruh pesan grup secara otomatis.

Jangan mengirim password, OTP, API Key, dokumen rahasia atau media pribadi tanpa izin.

.reset — Hapus memori AI lokal
.ai off — Matikan AI otomatis pribadi
`);

                            break;

                        // ======================
                        // OWNER INFORMATION
                        // ======================

                        case 'owner':

                            await send(`
👑 *OWNER INFORMATION*

Nama: ${config.owner}
Nomor: +${config.ownerNumber}
Akses: Administrator bot
`);

                            break;

                        // ======================
                        // CHANGE NAME
                        // ======================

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

                            await send(

                                '✅ Nama menu bot berhasil diperbarui.'
                            );

                            break;

                        // ======================
                        // GROUP RULES
                        // ======================

                        case 'setrules': {

                            if (

                                !isGroup ||

                                !args ||

                                args.length > 2000
                            ) {

                                await send(

                                    'Contoh:\n' +

                                    '.setrules Sopan | Dilarang spam'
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

                                '✅ Peraturan grup diperbarui.'
                            );

                            break;
                        }

                        // ======================
                        // GLOBAL SETTINGS
                        // ======================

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

                                        'Aktifkan aiEnabled pada config.js.'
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

                        // ======================
                        // GROUP LIST
                        // ======================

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

// ==========================================
// START PROGRAM
// ==========================================

startBot().catch(console.error);
