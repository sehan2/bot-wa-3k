
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState
} from 'baileys';

import pino from 'pino';
import qrcode from 'qrcode-terminal';

import config from './config.js';

import {
    askAI,
    resetMemory,
    model
} from './ai.js';

process.umask(0o077);

const lastReply = new Map();
const privateAI = new Set();
const seenMessages = new Map();

const startedAt = Date.now();

// ==========================
// FORMAT UPTIME
// ==========================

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

// ==========================
// MENU UTAMA
// ==========================

function getMenu(name, chatType) {

    const p = config.prefix;

    return `
╭━━〔 *${config.name}* 〕━━╮
┃
┃ 👋 Halo, ${name}
┃ 🟢 Status : Online
┃ ⚙️ Versi : ${config.version}
┃ 💻 Server : Kali Linux
┃ 💬 Chat : ${chatType}
┃ 🧠 AI : ${config.aiEnabled ? 'ON' : 'OFF'}
┃
╰━━━━━━━━━━━━━━━━╯

╭──「 🧠 *ARTIFICIAL INTELLIGENCE* 」
│ ◈ ${p}ai [pertanyaan]
│ ◈ ${p}ai on
│ ◈ ${p}ai off
│ ◈ ${p}reset
│ ◈ ${p}translate [bahasa]: [teks]
╰────────────────

╭──「 📂 *GENERAL MENU* 」
│ ◈ ${p}menu
│ ◈ ${p}ping
│ ◈ ${p}info
│ ◈ ${p}rules
│ ◈ ${p}time
│ ◈ ${p}owner
│ ◈ ${p}help
│ ◈ ${p}privacy
│ ◈ ${p}uptime
│ ◈ ${p}status
╰────────────────

╭──「 📌 *SYSTEM INFORMATION* 」
│ Model : ${model}
│ Prefix : ${p}
│ Platform : WhatsApp
│ Support : Group & Private
╰────────────────

_AI menggunakan layanan OpenAI._
_Pertanyaan AI dikirim ke layanan tersebut._

© ${new Date().getFullYear()} ${config.name}
`;
}

// ==========================
// PRIVASI AI
// ==========================

function getPrivacy() {

    return `
🔐 *PRIVASI MAKO GHOIB AI*

Pertanyaan yang dikirim ke fitur AI
diproses menggunakan layanan OpenAI.

Bot menyimpan konteks sementara
di RAM, terpisah untuk setiap pengguna.

Jangan mengirim password, OTP,
dokumen rahasia atau data pribadi sensitif.

Ketik .reset untuk menghapus memori lokal.

Ketik .ai off untuk menghentikan
mode AI otomatis di chat pribadi.

Pesan grup biasa tidak dikirim ke AI.
`;
}

// ==========================
// START BOT
// ==========================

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

    sock.ev.on('creds.update', saveCreds);

    let reconnectScheduled = false;

    // ==========================
    // KONEKSI WHATSAPP
    // ==========================

    sock.ev.on(
        'connection.update',
        async (update) => {

            const {
                connection,
                lastDisconnect,
                qr
            } = update;

            if (qr) {

                console.log('Scan QR WhatsApp:');

                qrcode.generate(qr, {
                    small: true
                });
            }

            if (connection === 'open') {

                console.log(`
================================
       MAKO GHOIB AI BOT
================================
Status      : ONLINE
Version     : ${config.version}
AI          : ${config.aiEnabled}
Model       : ${model}
PrivateChat : ${config.privateChat}
Group AI    : ${config.groupAI}
API Key     : ${
    process.env.OPENAI_API_KEY
        ? 'Configured'
        : 'Not configured'
}
================================
`);

                try {

                    const groups =
                        await sock
                        .groupFetchAllParticipating();

                    for (
                        const group of
                        Object.values(groups)
                    ) {

                        const allowed =
                            config.allowedGroups
                            .includes(group.id);

                        console.log(
                            allowed
                                ? '[AKTIF]'
                                : '[NONAKTIF]',
                            group.subject,
                            ':',
                            group.id
                        );
                    }

                } catch (error) {

                    console.error(
                        'Gagal membaca daftar grup.'
                    );
                }
            }

            if (connection === 'close') {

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
                ].filter(x => x !== undefined);

                if (stopReasons.includes(status)) {

                    console.log(
                        'Periksa perangkat tertaut.'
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

    // ==========================
    // MENERIMA PESAN
    // ==========================

    sock.ev.on(
        'messages.upsert',
        async ({ messages, type }) => {

            if (type !== 'notify') return;

            for (const msg of messages) {

                try {

                    if (!msg.message) continue;

                    // Mencegah bot membalas
                    // pesan yang dikirim sendiri

                    if (msg.key.fromMe) continue;

                    const jid = msg.key.remoteJid;

                    if (!jid) continue;

                    const isGroup =
                        jid.endsWith('@g.us');

                    const isPrivate =
                        jid.endsWith('@s.whatsapp.net') ||
                        jid.endsWith('@lid');

                    if (
                        !isGroup &&
                        !isPrivate
                    ) continue;

                    if (
                        isGroup &&
                        !config.allowedGroups
                            .includes(jid)
                    ) continue;

                    if (
                        isPrivate &&
                        !config.privateChat
                    ) continue;

                    const timestamp =
                        Number(msg.messageTimestamp);

                    if (
                        !Number.isFinite(timestamp)
                    ) continue;

                    if (
                        Math.abs(
                            Date.now() / 1000 -
                            timestamp
                        ) > 120
                    ) continue;

                    const sender = isGroup
                        ? msg.key.participant
                        : jid;

                    if (!sender) continue;

                    const memoryId = isGroup
                        ? `${jid}:${sender}`
                        : jid;

                    const messageId =
                        `${jid}:${msg.key.id}`;

                    const now = Date.now();

                    // Mencegah pesan ganda

                    for (
                        const [id, time] of
                        seenMessages
                    ) {

                        if (now - time > 300000) {
                            seenMessages.delete(id);
                        }
                    }

                    if (
                        seenMessages.has(messageId)
                    ) continue;

                    seenMessages.set(
                        messageId,
                        now
                    );

                    if (seenMessages.size > 5000) {

                        seenMessages.delete(
                            seenMessages.keys()
                                .next().value
                        );
                    }

                    let content = msg.message;

                    // Membaca pesan sementara

                    if (
                        content.ephemeralMessage
                            ?.message
                    ) {

                        content =
                            content.ephemeralMessage
                                .message;
                    }

                    const text = (
                        content.conversation ||
                        content.extendedTextMessage
                            ?.text ||
                        ''
                    ).trim();

                    if (!text) continue;

                    const prefix = config.prefix;

                    const name =
                        msg.pushName || 'Teman';

                    const chatType =
                        isGroup ? 'Grup' : 'Pribadi';

                    const isCommand =
                        text.startsWith(prefix);

                    const commandLine = isCommand
                        ? text.slice(prefix.length)
                            .trim()
                        : '';

                    const command = commandLine
                        .split(/\s+/)[0]
                        .toLowerCase();

                    const args = commandLine
                        .slice(command.length)
                        .trim();

                    const send = async (reply) => {

                        const output = String(reply);

                        await sock.sendMessage(
                            jid,
                            {
                                text: output.slice(
                                    0,
                                    12000
                                )
                            },
                            {
                                quoted: msg
                            }
                        );
                    };

                    // ==========================
                    // FUNGSI MENJAWAB AI
                    // ==========================

                    const aiReply = async (
                        question
                    ) => {

                        if (
                            isGroup &&
                            !config.groupAI
                        ) {

                            await send(
                                'AI grup dinonaktifkan.'
                            );

                            return;
                        }

                        try {

                            await sock
                                .sendPresenceUpdate(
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

                            await send(
                                '🤖 *MAKO GHOIB AI*\n\n' +
                                answer
                            );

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

                    // ==========================
                    // CHAT BIASA
                    // ==========================

                    if (!isCommand) {

                        // AI otomatis hanya pada
                        // chat pribadi yang memilih ON

                        if (
                            isPrivate &&
                            privateAI.has(jid)
                        ) {

                            await aiReply(text);

                            continue;
                        }

                        // Auto reply biasa

                        if (
                            isPrivate &&
                            config.autoReply
                        ) {

                            const last =
                                lastReply.get(jid) || 0;

                            if (
                                now - last >= 300000
                            ) {

                                lastReply.set(jid, now);

                                if (
                                    lastReply.size > 1000
                                ) {

                                    lastReply.delete(
                                        lastReply.keys()
                                            .next().value
                                    );
                                }

                                await send(`
╭──「 *MAKO GHOIB AI* 」
│ 👋 Halo, ${name}!
│ Selamat datang.
╰────────────────

Saya adalah asisten virtual AI.

🧠 .ai [pertanyaan]
📋 .menu
💬 .ai on
🔐 .privacy

Untuk mengobrol otomatis dengan AI,
ketik .ai on.

Pertanyaan AI dikirim ke OpenAI
untuk diproses. Hindari data rahasia.
`);
                            }
                        }

                        continue;
                    }

                    console.log(
                        'Perintah:',
                        command,
                        '| Chat:',
                        chatType
                    );

                    // ==========================
                    // DAFTAR PERINTAH
                    // ==========================

                    switch (command) {

                        case 'menu':

                            await send(
                                getMenu(name, chatType)
                            );

                            break;

                        case 'ping':

                            await send(`
🏓 *PONG!*

🟢 Status: Online
⚙️ Versi: ${config.version}
💻 Server: Kali Linux
`);

                            break;

                        case 'ai': {

                            const mode =
                                args.toLowerCase();

                            if (mode === 'on') {

                                if (!isPrivate) {

                                    await send(
                                        'Mode AI otomatis ' +
                                        'hanya untuk chat pribadi. ' +
                                        'Di grup gunakan .ai pertanyaan.'
                                    );

                                    break;
                                }

                                if (
                                    !config.aiEnabled ||
                                    !process.env.OPENAI_API_KEY
                                ) {

                                    await send(
                                        'AI belum tersedia.'
                                    );

                                    break;
                                }

                                if (
                                    privateAI.size >= 1000 &&
                                    !privateAI.has(jid)
                                ) {

                                    await send(
                                        'Mode otomatis sedang penuh.'
                                    );

                                    break;
                                }

                                privateAI.add(jid);

                                await send(`
🧠 *MODE AI AKTIF*

Sekarang kamu bisa mengirim
pertanyaan tanpa menggunakan .ai.

Pesan teks berikutnya akan
diproses menggunakan OpenAI.

Jangan kirim data rahasia.

Ketik .ai off untuk berhenti.
`);

                                break;
                            }

                            if (mode === 'off') {

                                privateAI.delete(jid);

                                await send(
                                    '✅ Mode AI otomatis ' +
                                    'dinonaktifkan.'
                                );

                                break;
                            }

                            if (!args) {

                                await send(
                                    'Gunakan .ai pertanyaan\n\n' +
                                    'Contoh:\n' +
                                    '.ai Jelaskan bahasa Python'
                                );

                                break;
                            }

                            await aiReply(args);

                            break;
                        }

                        case 'translate':

                            if (!args.includes(':')) {

                                await send(
                                    'Contoh:\n' +
                                    '.translate Inggris: ' +
                                    'Selamat pagi'
                                );

                                break;
                            }

                            await aiReply(
                                'Terjemahkan teks berikut ' +
                                'sesuai bahasa tujuan: ' +
                                args
                            );

                            break;

                        case 'reset':

                            if (
                                resetMemory(memoryId)
                            ) {

                                await send(
                                    '🧹 Memori percakapan ' +
                                    'AI lokal berhasil direset.'
                                );

                            } else {

                                await send(
                                    'Tunggu hingga AI selesai, ' +
                                    'lalu ulangi .reset.'
                                );
                            }

                            break;

                        case 'privacy':

                            await send(getPrivacy());

                            break;

                        case 'info':

                            if (isGroup) {

                                const group =
                                    await sock
                                        .groupMetadata(jid);

                                await send(`
📋 *INFORMASI GRUP*

Nama: ${group.subject}
Anggota: ${group.participants.length}
Status Bot: Online
`);

                            } else {

                                await send(`
🤖 *INFORMASI BOT*

Nama: ${config.name}
Versi: ${config.version}
Model AI: ${model}
Owner: ${config.owner}
Platform: WhatsApp
`);

                            }

                            break;

                        case 'rules':

                            await send(
                                '📜 *PERATURAN GRUP*\n\n' +
                                config.defaultRules
                            );

                            break;

                        case 'time':

                            await send(
                                '🕒 *WAKTU INDONESIA*\n\n' +
                                new Date().toLocaleString(
                                    'id-ID',
                                    {
                                        timeZone:
                                            config.timezone
                                    }
                                )
                            );

                            break;

                        case 'owner':

                            await send(`
👑 *OWNER BOT*

Nama: ${config.owner}
Bot: ${config.name}
`);

                            break;

                        case 'uptime':

                            await send(
                                '⏱️ *UPTIME BOT*\n\n' +
                                getUptime()
                            );

                            break;

                        case 'status':

                            await send(`
📊 *SYSTEM STATUS*

🟢 WhatsApp: Online
🧠 AI: ${config.aiEnabled ? 'ON' : 'OFF'}
⚙️ Model: ${model}
💻 Node.js: ${process.version}
⏱️ Uptime: ${getUptime()}
💬 Private AI: ${privateAI.has(jid) ? 'ON' : 'OFF'}
`);

                            break;

                        case 'help':

                            await send(`
📖 *BANTUAN BOT*

.menu — Daftar fitur
.ai pertanyaan — Tanya AI
.ai on — AI otomatis pribadi
.ai off — Matikan AI otomatis
.reset — Reset memori
.privacy — Informasi privasi

Di grup, AI hanya menjawab
perintah yang ditujukan kepadanya.
`);

                            break;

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
                        'Message Error:',
                        error.code || error.name
                    );
                }
            }
        }
    );
}

startBot().catch(console.error);

