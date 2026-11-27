
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState
} from 'baileys';

import pino from 'pino';
import qrcode from 'qrcode-terminal';
import config from './config.js';

process.umask(0o077);

async function startBot() {

    const { state, saveCreds } =
        await useMultiFileAuthState('./session');

    const sock = makeWASocket({
        auth: state,
        logger: pino({ level: 'silent' }),
        markOnlineOnConnect: false,
        syncFullHistory: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {

        const {
            connection,
            lastDisconnect,
            qr
        } = update;

        if (qr) {
            console.log('Scan QR Code WhatsApp:');
            qrcode.generate(qr, { small: true });
        }

        if (connection === 'open') {

            console.log('========================');
            console.log('BOT WHATSAPP TERHUBUNG!');
            console.log('MakoGhoib~BOT');
            console.log('========================');

            try {
                const groups =
                    await sock.groupFetchAllParticipating();

                for (const group of Object.values(groups)) {
                    console.log(
                        group.subject + ' : ' + group.id
                    );
                }
            } catch (error) {
                console.error(error.message);
            }
        }

        if (connection === 'close') {

            const status =
                lastDisconnect?.error?.output?.statusCode;

            console.log('Koneksi terputus:', status);

            const stopReasons = [
                DisconnectReason.loggedOut,
                DisconnectReason.connectionReplaced,
                DisconnectReason.badSession,
                DisconnectReason.forbidden
            ];

            if (!stopReasons.includes(status)) {
                setTimeout(() => {
                    startBot().catch(console.error);
                }, 5000);
            } else {
                console.log('Periksa sesi perangkat tertaut.');
            }
        }
    });

    sock.ev.on('messages.upsert', async ({
        messages, type
    }) => {

        if (type !== 'notify') return;

        for (const msg of messages) {

            try {

                if (!msg.message) continue;
                // if (msg.key.fromMe) continue;

                const jid = msg.key.remoteJid;
		console.log('====================');
		console.log('Pesan masuk!');
		console.log('ID Chat:', jid);
		console.log('Dari akun sendiri:', msg.key.fromMe);
		console.log('Grup diizinkan:', config.allowedGroups.includes(jid));
		console.log('====================');

                if (!jid?.endsWith('@g.us')) continue;
                if (!config.allowedGroups.includes(jid)) continue;

                const timestamp = Number(msg.messageTimestamp);

                if (!Number.isFinite(timestamp)) continue;
                if (Math.abs(Date.now() / 1000 - timestamp) > 120) continue;

                const text =
                    msg.message.conversation ||
                    msg.message.extendedTextMessage?.text ||
                    '';

                const command = text.trim().toLowerCase();

                let reply;

                switch (command) {

                    case '.ping':
                        reply = '🏓 Pong! Bot aktif.';
                        break;

                    case '.menu':
                        reply = `
╔══「 @3k GROUP BOT 」
║ Status: Online 🟢
╚══════════════════

📋 MENU BOT

.menu - Menu utama
.ping - Cek bot
.info - Informasi grup
.rules - Peraturan grup
.time - Waktu WIB

Powered by Kali Linux
`;
                        break;

                    case '.info': {
                        const group =
                            await sock.groupMetadata(jid);

                        reply =
                            'Nama grup: ' + group.subject +
                            '\nAnggota: ' + group.participants.length;
                        break;
                    }

                    case '.rules':
                        reply = config.defaultRules;
                        break;

                    case '.time':
                        reply = new Date().toLocaleString('id-ID', {
                            timeZone: 'Asia/Jakarta'
                        });
                        break;

                    default:
                        continue;
                }

                await sock.sendMessage(jid, {
                    text: reply
                });

            } catch (error) {
                console.error(error.message);
            }
        }
    });
}

startBot().catch(console.error);
