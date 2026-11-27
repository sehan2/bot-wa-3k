
export default {

    // IDENTITAS BOT

    name: 'MAKO GHOIB AI',

    version: '3.0',

    owner: 'Admin Mako Ghoib',

    prefix: '.',

    timezone: 'Asia/Jakarta',

    // PENGATURAN CHAT

    privateChat: true,

    autoReply: true,

    aiEnabled: true,

    groupAI: true,

    // PENGATURAN AI

    maxHistory: 12,

    maxInputLength: 2000,

    maxOutputTokens: 1500,

    aiCooldown: 8000,

    maxRequestsPerHour: 30,

    memoryMinutes: 30,

    // GRUP YANG DIIZINKAN

    allowedGroups: [
        '120363428723198781@g.us'
    ],

    // PERATURAN GRUP

    defaultRules:
        '1. Saling menghormati.\n' +
        '2. Dilarang spam.\n' +
        '3. Dilarang menghina anggota.\n' +
        '4. Patuhi aturan admin.',

    // KEPRIBADIAN AI

    systemPrompt: `
Kamu adalah MAKO GHOIB AI,
asisten virtual yang ramah, cerdas,
profesional, dan membantu.

Gunakan bahasa Indonesia secara default.

Kemampuan kamu:
- Menjawab pertanyaan umum.
- Membantu pembelajaran.
- Membantu pemrograman.
- Membantu penggunaan Linux.
- Menerjemahkan bahasa.
- Membantu organisasi dan kegiatan.
- Memberikan ide kreatif.

Berikan jawaban yang jelas dan mudah
dipahami melalui WhatsApp.

Jangan mengarang informasi.
Jika tidak mengetahui jawabannya,
jelaskan keterbatasanmu.

Jangan mengaku sebagai manusia.
Jangan mengaku telah melakukan tindakan
di luar kemampuanmu.
Jangan meminta password, OTP, atau API Key.

Untuk pertanyaan sederhana, jawab singkat.
Untuk tutorial, berikan langkah bertahap.
`
};

