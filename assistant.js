
import {
    downloadContentFromMessage,
    jidNormalizedUser
} from 'baileys';

import PDFDocument from 'pdfkit';
import sharp from 'sharp';

import {
    askAI,
    generateImage,
    reserveUsage,
    rememberExchange,
    hasKey,
    UserError
} from './ai.js';

// ======================================
// KONFIGURASI MULTIMEDIA
// ======================================

const MAX_MEDIA = 10 * 1024 * 1024;

const active = new Set();
const cooldown = new Map();

const COOLDOWN = 5000;
const MAX_CONCURRENT = 3;

export const assistantCommands = new Set([

    'media',
    'gambar',
    'buatgambar',
    'cari',
    'video',
    'pdf'
]);

// ======================================
// PANDUAN MULTIMEDIA
// ======================================

export function mediaMenu() {

    return `
🎨 *MULTIMEDIA ASSISTANT*

*Pencarian gambar*
.gambar Naruto

*Pembuatan gambar AI*
.buatgambar Gunung saat matahari terbit

*Pencarian internet*
.cari Berita teknologi terbaru

*Pencarian video*
.video Tutorial Python pemula

*Pembuatan PDF*
.pdf Buat surat undangan rapat

*Analisis media*
Kirim foto dengan tag bot dan pertanyaan.
Atau reply media milikmu dengan .ai.

Mendukung foto, PDF, audio dan video
dengan ukuran maksimal 10 MB.

Kamu juga bisa menggunakan bahasa biasa
dengan men-tag akun bot.

_Lampiran yang diminta untuk dianalisis akan diproses oleh Gemini._
`.trim();
}

// ======================================
// NORMALISASI MEDIA
// ======================================

function normalize(id) {

    if (
        typeof id !== 'string' ||
        !id.includes('@')
    ) return '';

    return jidNormalizedUser(id);
}

function unwrap(content) {

    for (let i = 0; i < 5; i++) {

        if (!content) return null;

        // Hormati media sekali lihat.

        if (
            content.viewOnceMessage ||
            content.viewOnceMessageV2 ||
            content.viewOnceMessageV2Extension
        ) {

            return null;
        }

        const next =

            content.ephemeralMessage?.message ||

            content.documentWithCaptionMessage
                ?.message;

        if (!next) break;

        content = next;
    }

    return content;
}

export function getContext(content) {

    return (

        content?.extendedTextMessage
            ?.contextInfo ||

        content?.imageMessage
            ?.contextInfo ||

        content?.videoMessage
            ?.contextInfo ||

        content?.documentMessage
            ?.contextInfo ||

        content?.audioMessage
            ?.contextInfo ||

        {}
    );
}

function getMedia(content) {

    content = unwrap(content);

    if (!content) return null;

    const entries = [

        ['imageMessage', 'image', 'image/jpeg'],

        ['videoMessage', 'video', 'video/mp4'],

        ['audioMessage', 'audio', 'audio/ogg'],

        [
            'documentMessage',
            'document',
            'application/octet-stream'
        ]
    ];

    for (const [key, type, fallback] of entries) {

        const item = content[key];

        if (!item || item.viewOnce) continue;

        return {

            item,

            type,

            mimeType: (
                item.mimetype || fallback
            ).split(';')[0].toLowerCase()
        };
    }

    return null;
}

export function hasMedia(content) {

    return Boolean(getMedia(content));
}

// ======================================
// DOWNLOAD MEDIA WHATSAPP
// ======================================

async function readMedia(
    content,
    context,
    senderAliases,
    botIds,
    isGroup
) {

    let media = getMedia(content);

    if (!media && context.quotedMessage) {

        media = getMedia(
            context.quotedMessage
        );

        if (media && isGroup) {

            const allowed = new Set(

                [
                    ...senderAliases,
                    ...botIds
                ]

                    .map(normalize)

                    .filter(Boolean)
            );

            if (
                !allowed.has(
                    normalize(context.participant)
                )
            ) {

                throw new UserError(
                    'Untuk menjaga privasi, minta pengirim asli ' +
                    'untuk meminta analisis media tersebut.'
                );
            }
        }
    }

    if (!media) return null;

    const supported = new Set([

        'image/jpeg',
        'image/png',
        'image/webp',

        'application/pdf',

        'audio/ogg',
        'audio/mpeg',
        'audio/mp3',
        'audio/wav',
        'audio/mp4',
        'audio/aac',
        'audio/flac',

        'video/mp4'
    ]);

    if (!supported.has(media.mimeType)) {

        throw new UserError(
            'Format media belum didukung. Gunakan JPG, PNG, ' +
            'WebP, PDF, MP3, OGG, atau MP4.'
        );
    }

    const declaredSize = Number(
        media.item.fileLength || 0
    );

    if (declaredSize > MAX_MEDIA) {

        throw new UserError(
            'Ukuran media melebihi batas 10 MB.'
        );
    }

    if (
        media.type === 'audio' ||
        media.type === 'video'
    ) {

        if (
            Number(media.item.seconds || 0)
                > 180
        ) {

            throw new UserError(
                'Durasi audio atau video maksimal 3 menit.'
            );
        }
    }

    const stream =
        await downloadContentFromMessage(

            media.item,

            media.type,

            {
                options: {

                    signal:
                        AbortSignal.timeout(30000)
                }
            }
        );

    const chunks = [];

    let size = 0;

    try {

        for await (const chunk of stream) {

            size += chunk.length;

            if (size > MAX_MEDIA) {

                throw new UserError(
                    'Ukuran media terlalu besar.'
                );
            }

            chunks.push(chunk);
        }

    } finally {

        stream.destroy?.();
    }

    let buffer = Buffer.concat(chunks);

    if (!buffer.length) {

        throw new UserError(
            'Lampiran tidak berhasil dibaca.'
        );
    }

    let mimeType = media.mimeType;

    // Normalisasi gambar menjadi JPEG.

    if (mimeType.startsWith('image/')) {

        buffer = await sharp(

            buffer,

            {
                limitInputPixels: 40000000
            }
        )
            .rotate()
            .resize({

                width: 1600,

                height: 1600,

                fit: 'inside',

                withoutEnlargement: true
            })
            .jpeg({ quality: 85 })
            .toBuffer();

        mimeType = 'image/jpeg';
    }

    if (mimeType === 'audio/mp3') {

        mimeType = 'audio/mpeg';
    }

    return {

        buffer,

        mimeType,

        type: media.type
    };
}

// ======================================
// BRAVE SEARCH API
// ======================================

function plain(value) {

    return String(value || '')

        .replace(/<[^>]*>/g, '')

        .replace(/&amp;/g, '&')

        .replace(/&quot;/g, '"')

        .replace(/&#39;/g, "'")

        .trim();
}

function safeLink(value) {

    try {

        const url = new URL(value);

        if (
            !['https:', 'http:']
                .includes(url.protocol) ||

            url.username ||

            url.password
        ) {

            return '';
        }

        return url.href;

    } catch {

        return '';
    }
}

async function braveSearch(
    type,
    query,
    count = 5
) {

    const key = process.env.BRAVE_API_KEY;

    if (!hasKey(key)) {

        throw new UserError(
            'Fitur pencarian internet belum dikonfigurasi. ' +
            'Owner perlu menambahkan BRAVE_API_KEY.'
        );
    }

    const url = new URL(

        `https://api.search.brave.com/res/v1/${type}/search`
    );

    url.searchParams.set(

        'q',

        query.slice(0, 300)
    );

    url.searchParams.set(
        'count',
        String(count)
    );

    url.searchParams.set(
        'safesearch',
        'strict'
    );

    reserveUsage('search');

    const response = await fetch(

        url,

        {
            redirect: 'error',

            headers: {

                'Accept':
                    'application/json',

                'X-Subscription-Token':
                    key
            },

            signal:
                AbortSignal.timeout(20000)
        }
    );

    if (!response.ok) {

        console.error(

            '[BRAVE HTTP]',

            response.status
        );

        if (response.status === 429) {

            throw new UserError(
                'Kuota Brave Search sedang habis.'
            );
        }

        if (
            response.status === 401 ||
            response.status === 403
        ) {

            throw new UserError(
                'Periksa API Key atau paket Brave Search.'
            );
        }

        throw new UserError(
            `Pencarian mengalami kendala (${response.status}).`
        );
    }

    return response.json();
}

// ======================================
// DOWNLOAD GAMBAR DARI PROXY BRAVE
// ======================================

async function downloadImage(url) {

    const parsed = new URL(url);

    // Jangan mengambil URL sembarang
    // yang dikirim pengguna.

    if (

        parsed.protocol !== 'https:' ||

        parsed.hostname !==
            'imgs.search.brave.com' ||

        parsed.port ||

        parsed.username ||

        parsed.password

    ) {

        throw new Error(
            'Unsupported image host'
        );
    }

    const response = await fetch(

        parsed,

        {
            redirect: 'error',

            signal:
                AbortSignal.timeout(20000)
        }
    );

    if (!response.ok || !response.body) {

        throw new Error(
            'Image download failed'
        );
    }

    const contentType =
        response.headers.get(
            'content-type'
        ) || '';

    if (
        !contentType.startsWith('image/')
    ) {

        throw new Error(
            'Invalid image content'
        );
    }

    const chunks = [];

    let size = 0;

    for await (
        const chunk of response.body
    ) {

        size += chunk.length;

        if (size > MAX_MEDIA) {

            throw new Error(
                'Image too large'
            );
        }

        chunks.push(Buffer.from(chunk));
    }

    return sharp(

        Buffer.concat(chunks),

        {
            limitInputPixels: 40000000
        }
    )
        .rotate()
        .resize({

            width: 1280,

            height: 1280,

            fit: 'inside',

            withoutEnlargement: true
        })
        .jpeg({
            quality: 85
        })
        .toBuffer();
}

// ======================================
// IMAGE SEARCH
// ======================================

async function searchImage(query) {

    const data = await braveSearch(

        'images',

        query,

        5
    );

    if (data.extra?.might_be_offensive) {

        throw new UserError(
            'Hasil gambar tidak dapat ditampilkan dengan aman.'
        );
    }

    for (const result of data.results || []) {

        const thumbnail =
            result.thumbnail?.src;

        const source =
            safeLink(result.url);

        if (!thumbnail || !source) continue;

        try {

            const buffer =
                await downloadImage(thumbnail);

            return {

                buffer,

                title:
                    plain(result.title)
                        .slice(0, 200) ||
                    query,

                source
            };

        } catch {

            // Coba hasil pencarian berikutnya.
        }
    }

    throw new UserError(
        'Belum menemukan gambar yang dapat dikirim. ' +
        'Coba kata kunci lain.'
    );
}

// ======================================
// WEB & VIDEO SEARCH
// ======================================

async function searchWeb(
    query,
    video = false
) {

    const data = await braveSearch(

        'web',

        video

            ? `site:youtube.com ${query}`

            : query,

        8
    );

    return (

        data.web?.results || []

    ).map(result => ({

        title:
            plain(result.title)
                .slice(0, 200),

        description:
            plain(result.description)
                .slice(0, 800),

        url:
            safeLink(result.url)

    })).filter(result => {

        if (!result.url) return false;

        if (!video) return true;

        const host =
            new URL(result.url).hostname;

        return (

            host === 'youtube.com' ||

            host.endsWith('.youtube.com') ||

            host === 'youtu.be'
        );

    }).slice(0, 5);
}

// ======================================
// PDF GENERATOR
// ======================================

function createPDF(body) {

    return new Promise(
        (resolve, reject) => {

            const doc = new PDFDocument({

                size: 'A4',

                margin: 55,

                info: {

                    Title:
                        'Dokumen MAKO GHOIB AI',

                    Author:
                        'MAKO GHOIB AI'
                }
            });

            const chunks = [];

            doc.on(

                'data',

                chunk => chunks.push(chunk)
            );

            doc.on(

                'end',

                () => resolve(
                    Buffer.concat(chunks)
                )
            );

            doc.on('error', reject);

            const text = String(body)

                .replace(/```/g, '')

                .replace(/\*\*/g, '')

                .replace(/^[#]+\s*/gm, '')

                .replace(/\p{Extended_Pictographic}/gu, '')

                .replace(/[\uFE0F\u200D]/g, '')

                .trim();

            doc
                .font('Helvetica-Bold')
                .fontSize(18)
                .fillColor('#20252B')
                .text('MAKO GHOIB AI');

            doc
                .font('Helvetica')
                .fontSize(9)
                .fillColor('#555555')
                .text('AI Generated Document');

            doc.moveDown(0.8);

            doc
                .moveTo(55, doc.y)
                .lineTo(
                    doc.page.width - 55,
                    doc.y
                )
                .strokeColor('#BBBBBB')
                .stroke();

            doc.moveDown(1.2);

            doc
                .font('Helvetica')
                .fontSize(11)
                .fillColor('#20252B')
                .text(text, {

                    lineGap: 4,

                    paragraphGap: 7
                });

            doc.end();
        }
    );
}

// ======================================
// INTENT DETECTION
// ======================================

function detectIntent(
    input,
    forced
) {

    const text = input.trim();

    if (forced) {

        return {

            type: forced,

            query: text
        };
    }

    const q = text.replace(

        /^(?:tolong|coba|boleh|bisa|sekarang|minta)\s+/i,

        ''
    ).trim();

    const patterns = [

        [
            'pdf',

            /^(?:buatkan|buat|bikin|jadikan|hasilkan)\s+(?:file\s+|dokumen\s+)?pdf\b[\s:,-]*(.*)$/i
        ],

        [
            'pdf',

            /^(?:buatkan|buat|bikin)\s+(.+?)\s+(?:dalam\s+(?:format\s+)?pdf|jadi\s+pdf|file\s+pdf)$/i
        ],

        [
            'generate',

            /^(?:buatkan|buat|bikin|generate|gambar(?:kan)?)\s+(?:sebuah\s+)?(?:foto|gambar|ilustrasi|poster|desain)\b[\s:,-]*(.*)$/i
        ],

        [
            'image',

            /^(?:kirimkan|kirim|carikan|cari|tampilkan|kasih|berikan|lihatkan|tunjukkan)\s+(?:aku\s+|saya\s+)?(?:foto|gambar|wallpaper)\b[\s:,-]*(.*)$/i
        ],

        [
            'video',

            /^(?:carikan|cari|kirim|berikan|tampilkan)\s+(?:link\s+)?(?:video|youtube)\b[\s:,-]*(.*)$/i
        ],

        [
            'web',

            /^(?:carikan|cari|search|googling|telusuri|cek)\s+(.*)$/i
        ]
    ];

    for (const [type, regex] of patterns) {

        const match = q.match(regex);

        if (match) {

            return {

                type,

                query: match[1]
                    .replace(/\s+dong$/i, '')
                    .trim()
            };
        }
    }

    if (

        /\b(berita|harga|cuaca|kurs|skor|jadwal|informasi)\b/i
            .test(q) &&

        /\b(terbaru|terkini|hari ini|sekarang|live)\b/i
            .test(q)
    ) {

        return {

            type: 'web',

            query: q
        };
    }

    return {

        type: 'chat',

        query: text
    };
}

// ======================================
// MAIN MULTIMEDIA ASSISTANT
// ======================================

export async function runAssistant({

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

}) {

    const now = Date.now();

    for (const [id, ts] of cooldown) {

        if (now - ts > 600000) {

            cooldown.delete(id);
        }
    }

    if (active.has(memoryId)) {

        await send(
            '⏳ Pertanyaan sebelumnya masih diproses.'
        );

        return;
    }

    if (

        now -
        (cooldown.get(memoryId) || 0)

        < COOLDOWN
    ) {

        await send(
            '⏳ Beri jeda sekitar 5 detik sebelum meminta lagi.'
        );

        return;
    }

    if (active.size >= MAX_CONCURRENT) {

        await send(
            'AI sedang melayani beberapa pengguna. Coba kembali sebentar lagi.'
        );

        return;
    }

    active.add(memoryId);

    cooldown.set(memoryId, now);

    try {

        try {

            await sock.sendPresenceUpdate(
                'composing',
                jid
            );

        } catch {}

        const intent = detectIntent(

            question || '',

            forced
        );

        const query = intent.query;

        if (
            !query &&
            intent.type !== 'chat'
        ) {

            throw new UserError(
                'Tuliskan permintaan dengan lebih lengkap.'
            );
        }

        if (query.length > 5000) {

            throw new UserError(
                'Permintaan maksimal 5.000 karakter.'
            );
        }

        // ==================================
        // PENCARIAN GAMBAR INTERNET
        // ==================================

        if (intent.type === 'image') {

            const image =
                await searchImage(query);

            await sendPayload({

                image: image.buffer,

                mimetype: 'image/jpeg',

                caption:

                    `🖼️ *HASIL PENCARIAN GAMBAR*\n\n` +

                    `${image.title}\n\n` +

                    `*Sumber:* ${image.source}\n\n` +

                    '_Periksa sumber dan lisensi sebelum menggunakan ulang gambar._'
            });

            rememberExchange(

                memoryId,

                question,

                'Hasil pencarian gambar: ' +
                image.title +
                '\nSumber: ' +
                image.source
            );

            return;
        }

        // ==================================
        // PEMBUATAN GAMBAR AI
        // ==================================

        if (intent.type === 'generate') {

            if (

                process.env.IMAGE_OWNER_ONLY
                    !== 'false' &&

                !owner
            ) {

                throw new UserError(
                    'Pembuatan gambar AI saat ini khusus owner.'
                );
            }

            const raw =
                await generateImage(query);

            const image = await sharp(

                raw,

                {
                    limitInputPixels: 40000000
                }
            )
                .jpeg({ quality: 90 })
                .toBuffer();

            await sendPayload({

                image,

                mimetype: 'image/jpeg',

                caption:

                    `🎨 *GAMBAR AI*\n\n` +

                    query.slice(0, 500) +

                    '\n\n_Dibuat menggunakan Gemini._'
            });

            rememberExchange(

                memoryId,

                question,

                'Gambar AI telah dibuat untuk: ' +
                query
            );

            return;
        }

        // ==================================
        // PENCARIAN INTERNET
        // ==================================

        if (intent.type === 'web') {

            const results =
                await searchWeb(query);

            if (!results.length) {

                throw new UserError(
                    'Tidak menemukan hasil pencarian yang sesuai.'
                );
            }

            const answer = await askAI(

                memoryId,

                query,

                {
                    sources: results,

                    remember: false
                }
            );

            const sources = results.map(

                (r, i) =>

                    `${i + 1}. ${r.title}\n${r.url}`

            ).join('\n\n');

            const output =

                `🌐 *HASIL PENCARIAN INTERNET*\n\n` +

                answer +

                '\n\n*Sumber pencarian:*\n\n' +

                sources;

            await send(output);

            rememberExchange(

                memoryId,

                question,

                output
            );

            return;
        }

        // ==================================
        // PENCARIAN VIDEO
        // ==================================

        if (intent.type === 'video') {

            const results =
                await searchWeb(
                    query,
                    true
                );

            if (!results.length) {

                throw new UserError(
                    'Belum menemukan video yang sesuai.'
                );
            }

            const output =

                `🎬 *HASIL PENCARIAN VIDEO*\n\n` +

                results.map(

                    (r, i) =>

                        `${i + 1}. *${r.title}*\n` +

                        `${r.url}`

                ).join('\n\n');

            await send(output);

            rememberExchange(

                memoryId,

                question,

                output
            );

            return;
        }

        // ==================================
        // PEMBUATAN DOKUMEN PDF
        // ==================================

        if (intent.type === 'pdf') {

            const text = await askAI(

                memoryId,

                'Buat isi dokumen formal dan rapi. ' +

                'Gunakan bahasa biasa tanpa emoji dan ' +

                'tanpa tabel Markdown. Permintaan: ' +

                query
            );

            const pdf =
                await createPDF(text);

            await sendPayload({

                document: pdf,

                mimetype: 'application/pdf',

                fileName:
                    `MAKO-GHOIB-${Date.now()}.pdf`,

                caption:

                    '📄 *DOKUMEN PDF*\n\n' +

                    'Dokumen berhasil dibuat.\n' +

                    'Silakan periksa kembali isinya.'
            });

            return;
        }

        // ==================================
        // ANALISIS MEDIA
        // ==================================

        const attachment = await readMedia(

            content,

            context,

            senderAliases,

            botIds,

            isGroup
        );

        if (attachment) {

            const prompt = query ||

                'Jelaskan isi media ini secara jelas.';

            const answer = await askAI(

                memoryId,

                prompt,

                {
                    attachment
                }
            );

            await send(

                '🔎 *ANALISIS MEDIA*\n\n' +

                answer
            );

            return;
        }

        // ==================================
        // AI CHAT BIASA
        // ==================================

        if (!query) {

            await send(
                'Halo! 👋 Ada yang bisa saya bantu?'
            );

            return;
        }

        const answer = await askAI(

            memoryId,

            query
        );

        await send(answer);

    } catch (err) {

        console.error(

            '[ASSISTANT ERROR]',

            err.name,

            err.code || ''
        );

        await send(

            err instanceof UserError

                ? '⚠️ ' + err.message

                : '⚠️ Maaf, fitur ini sedang mengalami kendala. ' +
                  'Coba kembali atau hubungi owner.'
        );

    } finally {

        active.delete(memoryId);

        try {

            await sock.sendPresenceUpdate(
                'paused',
                jid
            );

        } catch {}
    }
}
