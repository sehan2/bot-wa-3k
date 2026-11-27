
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState
} from 'baileys';

import {
    meetingCommands,
    handleMeeting,
    startMeetingScheduler
} from './meeting.js';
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
    askAI,
    resetMemory,
    model
} from './ai.js';

process.umask(0o077);

// ======================================
// KONFIGURASI BOT
// ======================================

const VERSION = '4.3';
const DEBUG = true;

const SERVER =
    process.platform === 'win32'
        ? 'Windows'
        : process.platform === 'linux'
            ? 'Linux'
            : process.platform;

const startedAt = Date.now();

const seenMessages = new Map();
const lastReply = new Map();
const privateAI = new Set();
const tagCooldown = new Map();

// ======================================
// DATABASE SETTINGS
// ======================================

const SETTINGS_FILE = new URL(
    './settings.json',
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
        fs.readFileSync(SETTINGS_FILE, 'utf8')
    );

    settings = {
        ...settings,
        ...saved
    };

} catch (error) {
    if (error.code !== 'ENOENT') {
        throw error;
    }
}

function saveSettings() {
    const temp = new URL(
        './settings.tmp',
        import.meta.url
    );

    fs.writeFileSync(
        temp,
        JSON.stringify(settings, null, 2),
        { mode: 0o600 }
    );

    fs.renameSync(temp, SETTINGS_FILE);
}

// ======================================
// PERINTAH PUBLIK
// ======================================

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
    'privacy',
    'status'
]);

// ======================================
// PERINTAH KHUSUS OWNER
// ======================================

const ownerCommands = new Set([
    ...moderationCommands,

    'setname',
    'setrules',
    'autoreply',
    'aistatus',
    'owner',
    'listgroup',
    'tagall',
    'tagadmin'
]);

// ======================================
// CACHE SYSTEM
// ======================================

function cleanCache(cache, ttl, max) {
    const now = Date.now();

    for (const [key, time] of cache) {
        if (now - time > ttl) {
            cache.delete(key);
        }
    }

    while (cache.size > max) {
        cache.delete(
            cache.keys().next().value
        );
    }
}

// ======================================
// UPTIME
// ======================================

function getUptime() {
    let seconds = Math.floor(
        (Date.now() - startedAt) / 1000
    );

    const days = Math.floor(seconds / 86400);
    seconds %= 86400;

    const hours = Math.floor(seconds / 3600);
    seconds %= 3600;

    const minutes = Math.floor(seconds / 60);
    seconds %= 60;

    return `${days} hari ${hours} jam ` +
        `${minutes} menit ${seconds} detik`;
}

// ======================================
// MENU UTAMA
// ======================================

function getMenu(name, chatType, owner) {
    const p = config.prefix;

    let menu = `
╭━━〔 *${settings.name}* 〕━━╮
┃
┃ 👋 Halo, ${name}!
┃ 🟢 Status : Online
┃ ⚙️ Version : ${VERSION}
┃ 💻 Server : ${SERVER}
┃ 💬 Chat : ${chatType}
┃ 👑 Role : ${owner ? 'OWNER' : 'USER'}
┃ 🧠 AI : ${settings.aiEnabled ? 'ON' : 'OFF'}
┃
╰━━━━━━━━━━━━━━━━╯

╭──「 🧠 *ARTIFICIAL INTELLIGENCE* 」
│
│ ◈ ${p}ai [pertanyaan]
│ ◈ ${p}ai on
│ ◈ ${p}ai off
│ ◈ ${p}translate [bahasa]: [teks]
│ ◈ ${p}reset
│
╰────────────────

╭──「 📂 *GENERAL MENU* 」
│
│ ◈ ${p}menu
│ ◈ ${p}ping
│ ◈ ${p}info
│ ◈ ${p}rules
│ ◈ ${p}time
│ ◈ ${p}uptime
│ ◈ ${p}status
│ ◈ ${p}privacy
│ ◈ ${p}help
│
╰────────────────

╭──「 💬 *SMART CHAT* 」
│
│ bot halo
│ bot siapa kamu?
│ bot bantu saya belajar Python
│
│ Atau mention akun bot.
│
╰────────────────
`;

    if (owner) {
        menu += `
╭──「 👑 *OWNER MENU* 」
│
│ ◈ ${p}setname [nama]
│ ◈ ${p}setrules [aturan]
│ ◈ ${p}autoreply on/off
│ ◈ ${p}aistatus on/off
│ ◈ ${p}owner
│ ◈ ${p}listgroup
│
╰────────────────

╭──「 📢 *GROUP TAGGING* 」
│
│ ◈ ${p}tagall [pesan]
│ ◈ ${p}tagadmin [pesan]
│
│ Cooldown: 5 menit per grup
│
╰────────────────

╭──「 🛡️ *SECURITY MENU* 」
│
│ ◈ ${p}hapus
│ ◈ ${p}del
│ ◈ ${p}delete
│ ◈ ${p}autodelete on/off
│ ◈ ${p}addword [kata]
│ ◈ ${p}delword [kata]
│ ◈ ${p}listword
│ ◈ ${p}antilink on/off
│ ◈ ${p}open
│ ◈ ${p}close
│
╰────────────────
`;
    }

    menu += `
╭──「 📌 *SYSTEM INFORMATION* 」
│
│ AI : Google Gemini
│ Group Access : ALL GROUPS
│ Prefix : ${p}
│ Security : Owner Protected
│ Server : ${SERVER}
│
╰────────────────

_Pertanyaan AI diproses oleh Google Gemini._

© ${new Date().getFullYear()} ${settings.name}
`;

    return menu;
}

// ======================================
// START WHATSAPP BOT
// ======================================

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

    // ==================================
    // CONNECTION HANDLER
    // ==================================

    sock.ev.on(
        'connection.update',
        async update => {

            const {
                connection,
                lastDisconnect,
                qr
            } = update;

            if (qr) {
                console.log(
                    'Scan QR Code WhatsApp:'
                );

                qrcode.generate(qr, {
                    small: true
                });
            }

            if (connection === 'open') {

                console.log(`
========================================
          MAKO GHOIB AI BOT
========================================
STATUS       : ONLINE
NAME         : ${settings.name}
VERSION      : ${VERSION}
SERVER       : ${SERVER}
OWNER        : ${config.ownerNumber}
ACCESS       : PUBLIC + OWNER
GROUP ACCESS : ALL GROUPS
PRIVATE CHAT : ${config.privateChat}
AI STATUS    : ${settings.aiEnabled}
AI MODEL     : ${model || 'Not configured'}
AUTO REPLY   : ${settings.autoReply}
TAG ALL      : AVAILABLE
TAG ADMIN    : AVAILABLE
API KEY      : ${
    process.env.GEMINI_API_KEY
        ? 'CONFIGURED'
        : 'NOT CONFIGURED'
}
========================================
`);

                try {
                    const groups =
                        await sock.groupFetchAllParticipating();

                    console.log('DAFTAR GRUP AKTIF:');

                    for (
                        const group of Object.values(groups)
                    ) {
                        console.log(
                            '[AKTIF]',
                            group.subject,
                            ':',
                            group.id
                        );
                    }

                    console.log(
                        'TOTAL GRUP:',
                        Object.keys(groups).length
                    );

                } catch (error) {
                    console.error(
                        'GROUP ERROR:',
                        error.message
                    );
                }
            }

            if (connection === 'close') {

                const status =
                    lastDisconnect?.error?.output?.statusCode;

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
                    item => item !== undefined
                );

                if (stopReasons.includes(status)) {
                    console.log(
                        'Periksa sesi WhatsApp.'
                    );
                    return;
                }

                if (!reconnectScheduled) {
                    reconnectScheduled = true;

                    console.log(
                        'Mencoba koneksi ulang...'
                    );

                    setTimeout(() => {
                        startBot().catch(console.error);
                    }, 5000);
                }
            }
        }
    );

    // ==================================
    // DETEKSI GRUP BARU
    // ==================================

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

    // ==================================
    // MESSAGE HANDLER
    // ==================================

    sock.ev.on(
        'messages.upsert',
        async ({ messages, type }) => {

            if (DEBUG) {
                console.log(
                    '[MESSAGE EVENT]',
                    type,
                    'Jumlah:',
                    messages.length
                );
            }

            if (type !== 'notify') return;

            for (const msg of messages) {

                try {

                    if (!msg.message) continue;

                    const jid = msg.key.remoteJid;

                    if (!jid || !msg.key.id) {
                        continue;
                    }

                    const isGroup =
                        jid.endsWith('@g.us');

                    const isPrivate =
                        jid.endsWith('@s.whatsapp.net') ||
                        jid.endsWith('@lid');

                    if (!isGroup && !isPrivate) {
                        continue;
                    }

                    // Semua grup diizinkan.

                    if (
                        isPrivate &&
                        !config.privateChat
                    ) {
                        continue;
                    }

                    // ==================
                    // FILTER PESAN LAMA
                    // ==================

                    const timestamp =
                        Number(msg.messageTimestamp);

                    if (!Number.isFinite(timestamp)) {
                        console.log(
                            '[SKIP] Timestamp tidak valid'
                        );
                        continue;
                    }

                    if (
                        Math.abs(
                            Date.now() / 1000 - timestamp
                        ) > 120
                    ) {
                        console.log(
                            '[SKIP] Pesan lama atau jam sistem berbeda'
                        );
                        continue;
                    }

                    // ==================
                    // ANTI DUPLICATE
                    // ==================

                    const messageId =
                        `${jid}:${msg.key.id}`;

                    cleanCache(
                        seenMessages,
                        6000,
                        5000
                    );

                    if (seenMessages.has(messageId)) {
                        continue;
                    }

                    seenMessages.set(
                        messageId,
                        Date.now()
                    );

                    // ==================
                    // BACA ISI PESAN
                    // ==================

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

                    const prefix = config.prefix;

                    const isCommand =
                        text.startsWith(prefix);

                    if (
                        msg.key.fromMe &&
                        !isCommand
                    ) {
                        continue;
                    }

                    // ==================
                    // VERIFIKASI OWNER
                    // ==================

                    const owner =
                        await isOwner(sock, msg);

                    if (
                        msg.key.fromMe &&
                        !owner
                    ) {
                        continue;
                    }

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

                    const name =
                        msg.pushName || 'Teman';

                    const chatType =
                        isGroup ? 'Grup' : 'Pribadi';

                    const memoryId =
                        JSON.stringify([jid, sender]);

                    // ==================
                    // PARSING COMMAND
                    // ==================

                    const commandLine = isCommand
                        ? text.slice(prefix.length).trim()
                        : '';

                    const command =
                        commandLine
                            .split(/\s+/)[0]
                            .toLowerCase();

                    const args =
                        commandLine
                            .slice(command.length)
                            .trim();

                    // ==================
                    // DEBUG TERMINAL
                    // ==================

                    if (DEBUG) {
                        console.log(
                            '=========================='
                        );

                        console.log('CHAT:', chatType);
                        console.log('JID:', jid);
                        console.log('OWNER:', owner);
                        console.log('FROM ME:', msg.key.fromMe);

                        console.log(
                            'COMMAND:',
                            command || '(pesan biasa)'
                        );

                        console.log('GROUP ALLOWED: TRUE');

                        console.log(
                            '=========================='
                        );
                    }

                    // ==================
                    // KIRIM PESAN
                    // ==================

                    const send = async reply => {

                        const output =
                            `🤖 *${settings.name}*\n\n` +
                            String(reply);

                        await sock.sendMessage(
                            jid,
                            {
                                text: output.slice(0, 12000)
                            },
                            {
                                quoted: msg
                            }
                        );

                        console.log(
                            '[SUCCESS] Balasan dikirim'
                        );
                    };

                    // ==================
                    // AUTO MODERATION
                    // ==================

                    if (isGroup) {

                        const removed =
                            await autoModeration({
                                sock,
                                msg,
                                jid,
                                text,
                                owner
                            });

                        if (removed) {
                            continue;
                        }
                    }

                    // ==================
                    // OWNER PROTECTION
                    // ==================

                    if (
                        isCommand &&
                        ownerCommands.has(command) &&
                        !owner
                    ) {

                        cleanCache(
                            lastReply,
                            600000,
                            1000
                        );

                        const key =
                            `denied:${memoryId}`;

                        const now = Date.now();

                        const last =
                            lastReply.get(key) || 0;

                        if (now - last >= 60000) {

                            lastReply.set(key, now);

                            await send(`
🔒 *ACCESS DENIED*

Perintah ini hanya dapat digunakan
oleh owner bot.

Silakan gunakan .menu untuk
melihat fitur publik.
`);
                        }

                        continue;
                    }

                    // ==================
                    // COMMAND TIDAK DIKENAL
                    // ==================

                    if (
                        isCommand &&
                        !publicCommands.has(command) &&
                        !ownerCommands.has(command)
                    ) {

                        if (isPrivate || owner) {

                            await send(
                                '❌ Perintah tidak ditemukan.\n' +
                                'Ketik .menu'
                            );
                        }

                        continue;
                    }

                    // ==================
                    // GOOGLE GEMINI AI
                    // ==================

                    const aiReply = async question => {

                        if (
                            !settings.aiEnabled ||
                            !config.aiEnabled
                        ) {

                            await send(
                                '⚠️ AI sedang dinonaktifkan.'
                            );

                            return;
                        }

                        if (
                            isGroup &&
                            !config.groupAI
                        ) {

                            await send(
                                '⚠️ AI grup dinonaktifkan.'
                            );

                            return;
                        }

                        if (!question.trim()) {

                            await send(
                                'Silakan masukkan pertanyaan.'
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

                            await send(answer);

                        } finally {

                            try {
                                await sock.sendPresenceUpdate(
                                    'paused',
                                    jid
                                );
                            } catch {}
                        }
                    };

                    // ==================
                    // DETEKSI MENTION
                    // ==================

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

                            if (lid) {
                                botIds.push(lid);
                            }

                        } catch {}
                    }

                    const mentionBot =
                        sameUser(
                            mentioned,
                            botIds
                        );

                    const callBot =
                        /^bot(?:[\s,:]+|$)/i.test(text);

                    // ==================
                    // SMART CHAT
                    // ==================

                    if (!isCommand) {

                        if (
                            isGroup &&
                            (callBot || mentionBot)
                        ) {

                            const question = text
                                .replace(
                                    /^bot(?:[\s,:]+|$)/i,
                                    ''
                                )
                                .replace(/@\d+/g, '')
                                .trim();

                            if (!question) {

                                await send(
                                    'Halo! Ada yang bisa saya bantu? 😊'
                                );

                            } else {
                                await aiReply(question);
                            }

                            continue;
                        }

                        // AI otomatis chat pribadi

                        if (
                            isPrivate &&
                            privateAI.has(memoryId)
                        ) {

                            await aiReply(text);
                            continue;
                        }

                        // Auto reply pribadi

                        if (
                            isPrivate &&
                            settings.autoReply
                        ) {

                            cleanCache(
                                lastReply,
                                600000,
                                1000
                            );

                            const key =
                                `welcome:${memoryId}`;

                            const last =
                                lastReply.get(key) || 0;

                            const now = Date.now();

                            if (now - last >= 300000) {

                                lastReply.set(key, now);

                                await send(`
╭──「 *WELCOME* 」
│
│ 👋 Halo, ${name}!
│ Selamat datang di
│ ${settings.name}.
│
╰────────────────

Saya adalah asisten virtual
berbasis kecerdasan buatan.

🧠 .ai [pertanyaan]
📂 .menu
💬 .ai on
🔐 .privacy

Ketik .ai on untuk mengaktifkan
percakapan AI otomatis.

Pertanyaan AI diproses oleh
Google Gemini. Hindari data rahasia.
`);
                            }
                        }

                        continue;
                    }

                    // ==================
                    // MODERATION COMMANDS
                    // ==================

                    if (moderationCommands.has(command)) {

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
                                send
                            });

                        if (handled) continue;
                    }

                    // ==================
                    // COMMAND SYSTEM
                    // ==================

                    switch (command) {

                        // ==================
                        // TAG ALL & TAG ADMIN
                        // ==================

                        case 'tagall':
                        case 'tagadmin': {

                            if (!owner) {

                                await send(
                                    '🔒 Perintah khusus owner.'
                                );

                                break;
                            }

                            if (!isGroup) {

                                await send(
                                    '❌ Perintah hanya berlaku di grup.'
                                );

                                break;
                            }

                            const permissions =
                                await groupPermissions(
                                    sock,
                                    jid,
                                    msg
                                );

                            if (
                                !permissions.senderAdmin ||
                                !permissions.botAdmin
                            ) {

                                await send(
                                    '⚠️ Owner dan bot harus menjadi admin grup.'
                                );

                                break;
                            }

                            cleanCache(
                                tagCooldown,
                                300000,
                                1000
                            );

                            const now = Date.now();

                            const last =
                                tagCooldown.get(jid) || 0;

                            if (now - last < 300000) {

                                const remaining =
                                    Math.ceil(
                                        (
                                            300000 -
                                            (now - last)
                                        ) / 1000
                                    );

                                await send(
                                    `⏳ Tunggu ${remaining} detik sebelum menggunakan tag kembali.`
                                );

                                break;
                            }

                            const group =
                                permissions.group;

                            const members =
                                command === 'tagadmin'

                                    ? group.participants.filter(
                                        member => isAdmin(member)
                                    )

                                    : group.participants;

                            const mentions = [
                                ...new Set(
                                    members
                                        .map(
                                            member => member.id
                                        )
                                        .filter(
                                            id => typeof id === 'string'
                                        )
                                )
                            ];

                            if (!mentions.length) {

                                await send(
                                    'Tidak ada anggota yang dapat ditandai.'
                                );

                                break;
                            }

                            const heading =
                                command === 'tagadmin'
                                    ? 'TAG ADMIN'
                                    : 'TAG ALL';

                            const message =
                                args.slice(0, 1000) ||
                                'Mohon perhatian semuanya!';

                            let output = `
╭━━〔 *${settings.name}* 〕━━╮
┃
┃ 📢 *${heading}*
┃ 🏠 Grup: ${group.subject}
┃ 👥 Total: ${mentions.length}
┃
╰━━━━━━━━━━━━━━━━╯

📝 *PESAN:*
${message}

👥 *DAFTAR ANGGOTA:*

`;

                            for (const id of mentions) {

                                output +=
                                    `◈ @${id.split('@')[0].split(':')[0]}\n`;
                            }

                            output += `
━━━━━━━━━━━━━━━━
👑 Pengumuman dari admin
🤖 ${settings.name}
`;

                            tagCooldown.set(jid, now);

                            await sock.sendMessage(
                                jid,
                                {
                                    text: output,
                                    mentions: mentions
                                },
                                {
                                    quoted: msg
                                }
                            );

                            console.log(
                                '[TAG SUCCESS]',
                                command,
                                jid,
                                mentions.length
                            );

                            break;
                        }

                        // ==================
                        // MENU
                        // ==================

                        case 'menu':
                        case 'help':

                            await send(
                                getMenu(
                                    name,
                                    chatType,
                                    owner
                                )
                            );

                            break;

                        // ==================
                        // PING
                        // ==================

                        case 'ping':

                            await send(`
🏓 *PONG!*

🟢 Status : Online
⚙️ Versi : ${VERSION}
💻 Server : ${SERVER}
💬 Chat : ${chatType}
👑 Role : ${owner ? 'OWNER' : 'USER'}
`);

                            break;

                        // ==================
                        // AI CHAT
                        // ==================

                        case 'ai': {

                            const mode =
                                args.toLowerCase();

                            if (mode === 'on') {

                                if (
                                    !isPrivate ||
                                    msg.key.fromMe
                                ) {

                                    await send(
                                        'Mode AI otomatis hanya ' +
                                        'untuk chat pribadi dari ' +
                                        'akun pengguna lain.'
                                    );

                                    break;
                                }

                                if (
                                    !settings.aiEnabled ||
                                    !config.aiEnabled ||
                                    !process.env.GEMINI_API_KEY
                                ) {

                                    await send(
                                        '⚠️ AI belum tersedia.'
                                    );

                                    break;
                                }

                                if (
                                    privateAI.size >= 1000 &&
                                    !privateAI.has(memoryId)
                                ) {

                                    await send(
                                        'Mode AI otomatis sedang penuh.'
                                    );

                                    break;
                                }

                                privateAI.add(memoryId);

                                await send(`
🧠 *AI MODE ACTIVATED*

Sekarang kamu dapat mengobrol
tanpa menggunakan prefix.

Pertanyaan akan dikirim
ke Google Gemini.

Ketik .ai off untuk berhenti.
`);

                                break;
                            }

                            if (mode === 'off') {

                                privateAI.delete(memoryId);

                                await send(
                                    '✅ AI otomatis dinonaktifkan.'
                                );

                                break;
                            }

                            if (!args) {

                                await send(
                                    'Contoh:\n.ai Apa itu Linux?'
                                );

                                break;
                            }

                            await aiReply(args);

                            break;
                        }

                        // ==================
                        // TRANSLATE
                        // ==================

                        case 'translate':

                            if (!args.includes(':')) {

                                await send(
                                    'Contoh:\n' +
                                    '.translate Inggris: Selamat pagi'
                                );

                                break;
                            }

                            await aiReply(
                                'Terjemahkan teks sesuai ' +
                                'bahasa tujuan: ' +
                                args
                            );

                            break;

                        // ==================
                        // RESET MEMORY
                        // ==================

                        case 'reset':

                            await send(
                                resetMemory(memoryId)

                                    ? '✅ Memori AI lokal kamu direset.'

                                    : '⏳ Tunggu AI selesai memproses.'
                            );

                            break;

                        // ==================
                        // INFORMASI
                        // ==================

                        case 'info':

                            if (isGroup) {

                                const group =
                                    await sock.groupMetadata(jid);

                                await send(`
📋 *GROUP INFORMATION*

Nama: ${group.subject}
Anggota: ${group.participants.length}
Status Bot: Online
Akses: Public
`);

                            } else {

                                await send(`
🤖 *BOT INFORMATION*

Nama: ${settings.name}
Versi: ${VERSION}
AI: Google Gemini
Server: ${SERVER}
Status: Online
`);
                            }

                            break;

                        // ==================
                        // RULES
                        // ==================

                        case 'rules':

                            await send(
                                '📜 *PERATURAN*\n\n' +
                                (
                                    settings.rules[jid] ||
                                    config.defaultRules
                                )
                            );

                            break;

                        // ==================
                        // TIME
                        // ==================

                        case 'time':

                            await send(
                                '🕒 *WAKTU INDONESIA*\n\n' +
                                new Date().toLocaleString(
                                    'id-ID',
                                    {
                                        timeZone: config.timezone
                                    }
                                )
                            );

                            break;

                        // ==================
                        // UPTIME
                        // ==================

                        case 'uptime':

                            await send(
                                '⏱️ *BOT UPTIME*\n\n' +
                                getUptime()
                            );

                            break;

                        // ==================
                        // STATUS
                        // ==================

                        case 'status':

                            await send(`
📊 *SYSTEM STATUS*

Nama: ${settings.name}
Versi: ${VERSION}
WhatsApp: ONLINE
Server: ${SERVER}
AI: ${settings.aiEnabled ? 'ON' : 'OFF'}
Model: ${model || 'Not configured'}
Group Access: ALL GROUPS
Auto Reply: ${settings.autoReply ? 'ON' : 'OFF'}
Tag All: AVAILABLE
Tag Admin: AVAILABLE
Node.js: ${process.version}
Uptime: ${getUptime()}
Role: ${owner ? 'OWNER' : 'USER'}
`);

                            break;

                        // ==================
                        // PRIVACY
                        // ==================

                        case 'privacy':

                            await send(`
🔐 *PRIVASI BOT*

Pertanyaan AI diproses
menggunakan Google Gemini.

Konteks percakapan AI disimpan
sementara dalam RAM dan dipisahkan
untuk setiap pengguna dan chat.

Moderasi kata dilakukan secara lokal.

Jangan mengirim password, OTP,
API Key atau informasi rahasia.

.reset — Hapus memori AI lokal
.ai off — Matikan AI otomatis
`);

                            break;

                        // ==================
                        // OWNER INFORMATION
                        // ==================

                        case 'owner':

                            await send(`
👑 *SUPER ADMIN*

Nama: ${config.owner}
Nomor: +${config.ownerNumber}
Role: Full Owner
`);

                            break;

                        // ==================
                        // SET NAME
                        // ==================

                        case 'setname':

                            if (
                                !args ||
                                args.length > 60 ||
                                /[\r\n]/.test(args)
                            ) {

                                await send(
                                    'Contoh:\n' +
                                    '.setname MAKO GHOIB OFFICIAL'
                                );

                                break;
                            }

                            settings.name = args;

                            saveSettings();

                            await send(
                                '✅ Nama menu bot diubah menjadi:\n' +
                                settings.name
                            );

                            break;

                        // ==================
                        // SET RULES
                        // ==================

                        case 'setrules':

                            if (!isGroup) {

                                await send(
                                    '⚠️ Perintah khusus grup.'
                                );

                                break;
                            }

                            if (
                                !args ||
                                args.length > 2000
                            ) {

                                await send(
                                    'Contoh:\n' +
                                    '.setrules Dilarang spam | Sopan'
                                );

                                break;
                            }

                            settings.rules[jid] =
                                args.replace(/\|/g, '\n');

                            saveSettings();

                            await send(
                                '✅ Peraturan berhasil diperbarui.'
                            );

                            break;

                        // ==================
                        // AUTO REPLY SETTING
                        // ==================

                        case 'autoreply': {

                            const mode =
                                args.toLowerCase();

                            if (
                                !['on', 'off'].includes(mode)
                            ) {

                                await send(
                                    'Gunakan .autoreply on/off'
                                );

                                break;
                            }

                            settings.autoReply =
                                mode === 'on';

                            saveSettings();

                            await send(
                                '✅ AUTO REPLY: ' +
                                mode.toUpperCase()
                            );

                            break;
                        }

                        // ==================
                        // GLOBAL AI SETTING
                        // ==================

                        case 'aistatus': {

                            const mode =
                                args.toLowerCase();

                            if (
                                !['on', 'off'].includes(mode)
                            ) {

                                await send(
                                    'Gunakan .aistatus on/off'
                                );

                                break;
                            }

                            if (
                                mode === 'on' &&
                                !config.aiEnabled
                            ) {

                                await send(
                                    'Aktifkan aiEnabled di config.js dahulu.'
                                );

                                break;
                            }

                            settings.aiEnabled =
                                mode === 'on';

                            if (!settings.aiEnabled) {
                                privateAI.clear();
                            }

                            saveSettings();

                            await send(
                                '🧠 AI GLOBAL: ' +
                                mode.toUpperCase()
                            );

                            break;
                        }

                        // ==================
                        // LIST GROUP
                        // ==================

                        case 'listgroup': {

                            if (!isPrivate) {

                                await send(
                                    'Gunakan .listgroup di chat pribadi.'
                                );

                                break;
                            }

                            const groups =
                                await sock.groupFetchAllParticipating();

                            const list =
                                Object.values(groups);

                            let result = `
📋 *DAFTAR GRUP BOT*

Total grup: ${list.length}

`;

                            list.forEach(
                                (group, i) => {

                                    result +=
                                        `${i + 1}. ${group.subject}\n` +
                                        `ID: ${group.id}\n` +
                                        'Status: AKTIF ✅\n\n';
                                }
                            );

                            await send(result);

                            break;
                        }

                        // ==================
                        // DEFAULT COMMAND
                        // ==================

                        default:

                            if (isPrivate) {

                                await send(
                                    '❌ Perintah tidak ditemukan.\n' +
                                    'Ketik .menu'
                                );
                            }

                            break;
                    }

                } catch (error) {

                    console.error(
                        '[MESSAGE ERROR]',
                        error.name,
                        error.code || ''
                    );
                }
            }
        }
    );
}

// ======================================
// START PROGRAM
// ======================================

startBot().catch(console.error);
