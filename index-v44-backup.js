
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState
} from 'baileys';

import fs from 'node:fs';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

import config from './config.js';

import {
    isOwner,
    sameUser,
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

// ==========================================
// KONFIGURASI UTAMA
// ==========================================

const VERSION = '4.4';

const SERVER = process.platform === 'win32'
    ? 'Windows'
    : process.platform;

const PREFIX = config.prefix || '.';

const TAG_DELAY = 300000;

const startedAt = Date.now();

const seenMessages = new Map();
const lastReply = new Map();
const privateAI = new Set();
const tagCooldown = new Map();

// ==========================================
// DATABASE SETTINGS
// ==========================================

const SETTINGS = new URL(
    './settings.json',
    import.meta.url
);

const TEMP = new URL(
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
    settings = {
        ...settings,
        ...JSON.parse(
            fs.readFileSync(SETTINGS, 'utf8')
        )
    };
} catch (err) {
    if (err.code !== 'ENOENT') throw err;
}

function saveSettings() {
    fs.writeFileSync(
        TEMP,
        JSON.stringify(settings, null, 2),
        { mode: 0o600 }
    );

    fs.renameSync(TEMP, SETTINGS);
}

// ==========================================
// PUBLIC COMMANDS
// ==========================================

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

// ==========================================
// OWNER COMMANDS
// ==========================================

const ownerCommands = new Set([
    ...moderationCommands,
    ...meetingCommands,

    'setname',
    'setrules',
    'autoreply',
    'aistatus',
    'owner',
    'listgroup',
    'tagall',
    'tagadmin'
]);

// ==========================================
// CACHE SYSTEM
// ==========================================

function cleanCache(map, ttl, max) {

    for (const [key, time] of map) {
        if (Date.now() - time > ttl) {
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

// ==========================================
// UPTIME
// ==========================================

function uptime() {

    let s = Math.floor(
        (Date.now() - startedAt) / 1000
    );

    return `${Math.floor(s / 86400)} hari ` +
        `${Math.floor(s % 86400 / 3600)} jam ` +
        `${Math.floor(s % 3600 / 60)} menit ` +
        `${s % 60} detik`;
}

// ==========================================
// FORMAT PESAN
// ==========================================

function message(body) {

    return `🤖 *${settings.name}*\n\n` +
        String(body).trim();
}

// Merapikan pesan dari modul lama.

function cleanLegacy(body) {

    return String(body)
        .split('\n')
        .map(line => {

            if (/^\s*[╭╰]/u.test(line)) {

                const heading = line.match(
                    /「(.*?)」|〔(.*?)〕/u
                );

                return heading
                    ? (heading[1] || heading[2]).trim()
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

// ==========================================
// MENU UTAMA
// ==========================================

function getMenu(name, group, owner) {

    const section = (title, entries) =>
        `*${title}*\n` +
        entries.map(
            x => `• ${PREFIX}${x}`
        ).join('\n');

    const parts = [

        `Halo, ${name}!\n` +
        `Status: Online | v${VERSION}\n` +
        `Akses: ${owner ? 'Owner' : 'Anggota'} | ` +
        `${group ? 'Grup' : 'Pribadi'}`,

        section('📋 MENU UMUM', [
            'menu',
            'help',
            'ping',
            'info',
            'rules',
            'time',
            'uptime',
            'status',
            'privacy'
        ]),

        section('🧠 ASISTEN AI', [
            'ai [pertanyaan]',
            'ai on / off (pribadi)',
            'translate [bahasa]: [teks]',
            'reset'
        ]) +
        '\nPanggil dengan kata bot atau mention di grup.'
    ];

    if (owner) {

        parts.push(

            section('📅 JADWAL RAPAT', [
                'rapat',
                'listrapat',
                'batalrapat [ID]'
            ]) +
            '\nPengingat otomatis 60 menit sebelum rapat.',

            section('📢 PENGUMUMAN', [
                'tagall [pesan]',
                'tagadmin [pesan]'
            ]) +
            '\nJeda tag: 5 menit per grup.',

            section('🛡️ MODERASI', [
                'hapus / del / delete (reply)',
                'autodelete on / off',
                'addword [kata]',
                'delword [kata]',
                'listword',
                'antilink on / off',
                'open',
                'close'
            ]),

            section('⚙️ OWNER', [
                'owner',
                'setname [nama]',
                'setrules [aturan]',
                'autoreply on / off',
                'aistatus on / off',
                'listgroup (pribadi)'
            ])
        );
    }

    parts.push(
        '_Pertanyaan AI diproses oleh Google Gemini._'
    );

    return parts.join('\n\n');
}

// ==========================================
// START BOT
// ==========================================

async function startBot() {

    const { state, saveCreds } =
        await useMultiFileAuthState('./session');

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

                qrcode.generate(qr, {
                    small: true
                });
            }

            if (connection === 'open') {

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
GROUP       : ALL GROUPS
AI MODEL    : ${model || 'Not configured'}
SCHEDULER   : ACTIVE
========================================
`);

                try {

                    const groups =
                        await sock.groupFetchAllParticipating();

                    for (
                        const g of Object.values(groups)
                    ) {
                        console.log(
                            '[AKTIF]',
                            g.subject,
                            g.id
                        );
                    }

                } catch (err) {

                    console.error(
                        '[GROUP ERROR]',
                        err.name,
                        err.code || ''
                    );
                }
            }

            if (connection === 'close') {

                if (stopScheduler) {

                    stopScheduler();
                    stopScheduler = null;
                }

                const status =
                    lastDisconnect?.error
                        ?.output?.statusCode;

                const stopReasons = [
                    DisconnectReason.loggedOut,
                    DisconnectReason.connectionReplaced,
                    DisconnectReason.badSession,
                    DisconnectReason.forbidden
                ].filter(
                    x => x !== undefined
                );

                if (stopReasons.includes(status)) {

                    console.log(
                        'Periksa sesi WhatsApp:',
                        status
                    );

                    return;
                }

                if (!reconnectScheduled) {

                    reconnectScheduled = true;

                    setTimeout(() => {

                        startBot().catch(console.error);

                    }, 5000);
                }
            }
        }
    );

    // ======================================
    // GROUP UPDATE
    // ======================================

    sock.ev.on(
        'group-participants.update',
        u => console.log(
            '[GROUP UPDATE]',
            u.id,
            u.action
        )
    );

    // ======================================
    // MESSAGE HANDLER
    // ======================================

    sock.ev.on(
        'messages.upsert',
        async ({ messages, type }) => {

            if (type !== 'notify') return;

            for (const msg of messages) {

                try {

                    const jid = msg.key?.remoteJid;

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

                    // Semua grup diizinkan.

                    if (
                        !isGroup &&
                        (!isPrivate || !config.privateChat)
                    ) continue;

                    // Filter pesan lama.

                    const ts =
                        Number(msg.messageTimestamp);

                    if (
                        !Number.isFinite(ts) ||
                        Math.abs(
                            Date.now() / 1000 - ts
                        ) > 120
                    ) continue;

                    // Anti duplicate.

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

                    let content = msg.message;

                    for (let i = 0; i < 3; i++) {

                        const inner =
                            content.ephemeralMessage?.message ||
                            content.documentWithCaptionMessage?.message;

                        if (!inner) break;

                        content = inner;
                    }

                    const text = (
                        content.conversation ||
                        content.extendedTextMessage?.text ||
                        content.imageMessage?.caption ||
                        content.videoMessage?.caption ||
                        content.documentMessage?.caption ||
                        ''
                    ).trim();

                    if (!text) continue;

                    const isCommand =
                        text.startsWith(PREFIX);

                    if (
                        msg.key.fromMe &&
                        !isCommand
                    ) continue;

                    // ==================================
                    // OWNER VERIFICATION
                    // ==================================

                    const owner =
                        await isOwner(sock, msg);

                    if (
                        msg.key.fromMe &&
                        !owner
                    ) continue;

                    const sender = msg.key.fromMe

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

                    const memoryId =
                        JSON.stringify([jid, sender]);

                    const name =
                        msg.pushName || 'Teman';

                    const line = isCommand

                        ? text.slice(PREFIX.length).trim()

                        : '';

                    const command =
                        line.split(/\s+/)[0].toLowerCase();

                    const args =
                        line.slice(command.length).trim();

                    console.log(
                        '[MESSAGE]',
                        jid,
                        command || 'chat',
                        owner ? 'OWNER' : 'USER'
                    );

                    // ==================================
                    // SEND MESSAGE
                    // ==================================

                    const send = async (
                        body,
                        mentions = []
                    ) => {

                        await sock.sendMessage(

                            jid,

                            {
                                text: message(body)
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

                    // ==================================
                    // AUTO MODERATION
                    // ==================================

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

                    // ==================================
                    // OWNER PROTECTION
                    // ==================================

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
                                '🔒 *Akses ditolak*\n' +
                                'Perintah khusus owner.\n' +
                                'Gunakan .menu.'
                            );
                        }

                        continue;
                    }

                    if (
                        isCommand &&
                        !publicCommands.has(command) &&
                        !ownerCommands.has(command)
                    ) {

                        if (isPrivate || owner) {

                            await send(
                                'Perintah tidak ditemukan.\n' +
                                'Gunakan .menu.'
                            );
                        }

                        continue;
                    }

                    // ==================================
                    // GOOGLE GEMINI
                    // ==================================

                    const aiReply = async question => {

                        if (
                            !settings.aiEnabled ||
                            !config.aiEnabled ||
                            (isGroup && !config.groupAI)
                        ) {

                            return send(
                                '🧠 AI sedang dinonaktifkan.'
                            );
                        }

                        if (!question.trim()) {

                            return send(
                                'Silakan masukkan pertanyaan.'
                            );
                        }

                        try {

                            await sock.sendPresenceUpdate(
                                'composing',
                                jid
                            );

                        } catch {}

                        try {

                            await send(
                                await askAI(
                                    memoryId,
                                    question
                                )
                            );

                        } catch {

                            await send(
                                'AI belum dapat menjawab. ' +
                                'Coba kembali nanti.'
                            );

                        } finally {

                            try {

                                await sock.sendPresenceUpdate(
                                    'paused',
                                    jid
                                );

                            } catch {}
                        }
                    };

                    // ==================================
                    // SMART CHAT
                    // ==================================

                    if (!isCommand) {

                        const mentioned =

                            content.extendedTextMessage
                                ?.contextInfo?.mentionedJid ||

                            content.imageMessage
                                ?.contextInfo?.mentionedJid ||

                            content.videoMessage
                                ?.contextInfo?.mentionedJid ||

                            [];

                        const botIds = [
                            sock.user?.id,
                            sock.user?.lid
                        ];

                        if (mentioned.length) {

                            try {

                                const lid =
                                    await sock.signalRepository
                                        ?.lidMapping
                                        ?.getLIDForPN(
                                            sock.user?.id
                                        );

                                if (lid) botIds.push(lid);

                            } catch {}
                        }

                        if (
                            isGroup &&
                            (
                                /^bot(?:[\s,:]+|$)/i.test(text) ||
                                sameUser(mentioned, botIds)
                            )
                        ) {

                            const q = text
                                .replace(
                                    /^bot(?:[\s,:]+|$)/i,
                                    ''
                                )
                                .replace(/@\d+/g, '')
                                .trim();

                            if (q) {

                                await aiReply(q);

                            } else {

                                await send(
                                    'Halo! Ada yang bisa saya bantu?'
                                );
                            }

                        } else if (
                            isPrivate &&
                            privateAI.has(memoryId)
                        ) {

                            await aiReply(text);

                        } else if (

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

Selamat datang.

• .menu — daftar fitur
• .ai [pertanyaan] — tanya AI
• .ai on — obrolan otomatis
• .privacy — informasi privasi

_Pertanyaan AI diproses oleh Google Gemini._
`);
                        }

                        continue;
                    }

                    // ==================================
                    // MEETING SCHEDULER
                    // ==================================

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

                    // ==================================
                    // MODERATION COMMANDS
                    // ==================================

                    if (
                        moderationCommands.has(command)
                    ) {

                        if (!owner) continue;

                        if (
                            await handleModeration({
                                sock,
                                msg,
                                jid,
                                isGroup,
                                content,
                                command,
                                args,
                                send: sendLegacy
                            })
                        ) continue;
                    }

                    // ==================================
                    // COMMAND SYSTEM
                    // ==================================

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

                        // ==============================
                        // PING
                        // ==============================

                        case 'ping':

                            await send(`
🏓 *PONG!*

Status: Online
Versi: ${VERSION}
Server: ${SERVER}
`);

                            break;

                        // ==============================
                        // TAG ALL & TAG ADMIN
                        // ==============================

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

                                await send(
                                    '⏳ *Jeda pengumuman*\n' +
                                    `Coba lagi dalam ${Math.ceil(remaining / 1000)} detik.`
                                );

                                break;
                            }

                            const members =

                                command === 'tagadmin'

                                    ? p.group.participants.filter(
                                        isAdmin
                                    )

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

                            await send(`
📢 *${command === 'tagadmin'
    ? 'PENGUMUMAN ADMIN'
    : 'PENGUMUMAN GRUP'}*

Grup: ${p.group.subject}
Total: ${ids.length} anggota

${args.slice(0, 1000) || 'Mohon perhatian semuanya!'}

${ids.map(
    id => '@' + id.split('@')[0].split(':')[0]
).join(' ')}

_Terima kasih atas perhatiannya._
`, ids);

                            break;
                        }

                        // ==============================
                        // AI
                        // ==============================

                        case 'ai': {

                            const mode =
                                args.toLowerCase();

                            if (mode === 'on') {

                                if (
                                    !isPrivate ||
                                    msg.key.fromMe
                                ) {

                                    await send(
                                        'Mode otomatis hanya untuk chat pribadi pengguna.'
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
                                        'Mode otomatis sedang penuh.'
                                    );

                                    break;
                                }

                                privateAI.add(memoryId);

                                await send(`
🧠 *AI otomatis aktif*

Kirim pertanyaan tanpa prefix.
Pertanyaan diproses oleh Gemini.

Gunakan .ai off untuk berhenti.
`);

                            } else if (mode === 'off') {

                                privateAI.delete(memoryId);

                                await send(
                                    'AI otomatis dinonaktifkan.'
                                );

                            } else if (!args) {

                                await send(
                                    'Contoh: .ai Apa itu Linux?'
                                );

                            } else {

                                await aiReply(args);
                            }

                            break;
                        }

                        // ==============================
                        // TRANSLATE
                        // ==============================

                        case 'translate':

                            if (!args.includes(':')) {

                                await send(
                                    'Contoh: .translate Inggris: Selamat pagi'
                                );

                            } else {

                                await aiReply(
                                    'Terjemahkan sesuai bahasa tujuan: ' +
                                    args
                                );
                            }

                            break;

                        // ==============================
                        // RESET AI
                        // ==============================

                        case 'reset':

                            await send(

                                resetMemory(memoryId)

                                    ? 'Memori AI lokal kamu telah direset.'

                                    : 'AI masih memproses. Coba kembali.'
                            );

                            break;

                        // ==============================
                        // INFO
                        // ==============================

                        case 'info': {

                            if (isGroup) {

                                const g =
                                    await sock.groupMetadata(jid);

                                await send(`
📋 *INFORMASI GRUP*

Nama: ${g.subject}
Anggota: ${g.participants.length}
Akses: Publik
`);

                            } else {

                                await send(`
📋 *INFORMASI BOT*

Nama: ${settings.name}
Versi: ${VERSION}
Server: ${SERVER}
AI: Google Gemini
`);
                            }

                            break;
                        }

                        // ==============================
                        // RULES
                        // ==============================

                        case 'rules':

                            await send(
                                '📜 *PERATURAN*\n\n' +
                                (
                                    settings.rules[jid] ||
                                    config.defaultRules
                                )
                            );

                            break;

                        // ==============================
                        // TIME
                        // ==============================

                        case 'time':

                            await send(

                                '🕒 *WAKTU INDONESIA*\n' +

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

                        // ==============================
                        // UPTIME
                        // ==============================

                        case 'uptime':

                            await send(
                                '⏱️ *WAKTU AKTIF*\n' +
                                uptime()
                            );

                            break;

                        // ==============================
                        // STATUS
                        // ==============================

                        case 'status':

                            await send(`
📊 *STATUS SISTEM*

Versi: ${VERSION}
WhatsApp: Online
Server: ${SERVER}
AI: ${settings.aiEnabled ? 'Aktif' : 'Nonaktif'}
Akses grup: Semua grup
Pengingat rapat: ${stopScheduler ? 'Aktif' : 'Nonaktif'}
Auto reply: ${settings.autoReply ? 'Aktif' : 'Nonaktif'}
Uptime: ${uptime()}
`);

                            break;

                        // ==============================
                        // PRIVACY
                        // ==============================

                        case 'privacy':

                            await send(`
🔐 *PRIVASI*

Pertanyaan AI diproses Google Gemini.

Konteks disimpan sementara dan dipisahkan per pengguna serta chat.

Moderasi dilakukan secara lokal.

Jangan kirim password, OTP, atau API key.

.reset — reset memori lokal
.ai off — hentikan AI otomatis
`);

                            break;

                        // ==============================
                        // OWNER
                        // ==============================

                        case 'owner':

                            await send(`
👑 *OWNER*

Nama: ${config.owner}
Nomor: +${config.ownerNumber}
`);

                            break;

                        // ==============================
                        // SETNAME
                        // ==============================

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
                                '✅ Nama menu berhasil diperbarui.'
                            );

                            break;

                        // ==============================
                        // SETRULES
                        // ==============================

                        case 'setrules': {

                            if (
                                !isGroup ||
                                !args ||
                                args.length > 2000
                            ) {

                                await send(
                                    'Khusus grup.\n' +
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
                                args.replace(/\|/g, '\n');

                            saveSettings();

                            await send(
                                '✅ Peraturan grup diperbarui.'
                            );

                            break;
                        }

                        // ==============================
                        // AUTO REPLY & AI STATUS
                        // ==============================

                        case 'autoreply':
                        case 'aistatus': {

                            const mode =
                                args.toLowerCase();

                            if (
                                !['on', 'off'].includes(mode)
                            ) {

                                await send(
                                    `Gunakan ${PREFIX}${command} on/off`
                                );

                                break;
                            }

                            if (command === 'aistatus') {

                                if (
                                    mode === 'on' &&
                                    !config.aiEnabled
                                ) {

                                    await send(
                                        'Aktifkan aiEnabled di config.js terlebih dahulu.'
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
                                `✅ ${command === 'aistatus'
                                    ? 'AI global'
                                    : 'Auto reply'}: ` +
                                `${mode === 'on'
                                    ? 'Aktif'
                                    : 'Nonaktif'}`
                            );

                            break;
                        }

                        // ==============================
                        // LISTGROUP
                        // ==============================

                        case 'listgroup': {

                            if (!isPrivate) {

                                await send(
                                    'Gunakan .listgroup melalui chat pribadi.'
                                );

                                break;
                            }

                            const list = Object.values(
                                await sock.groupFetchAllParticipating()
                            );

                            await send(
                                '📋 *DAFTAR GRUP*\n' +
                                `Total: ${list.length}\n\n` +

                                list.map(
                                    (g, i) =>
                                        `${i + 1}. ${g.subject}\n${g.id}`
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
