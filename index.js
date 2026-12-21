require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const fs = require('fs');
const path = require('path');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const XLSX = require('xlsx');
const cron = require('node-cron');

const bot = new Telegraf(process.env.BOT_TOKEN);
const ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
const ADMIN_PHONE = '+998 88 176 26 66';

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const geminiModel = genAI.getGenerativeModel({ model: 'gemini-3.6-flash' });

// ==== Bot FAQAT shaxsiy chatlarda ishlaydi ====
// Guruh, kanal yoki boshqa turdagi chatlarga (masalan @Turk_akademisi kanaliga)
// bot hech qachon javob yozmasligi, xabar joylamasligi kerak.
bot.use((ctx, next) => {
  if (ctx.chat && ctx.chat.type !== 'private') {
    return; // e'tiborsiz qoldiramiz, hech narsa qilmaymiz
  }
  return next();
});

const AI_SYSTEM_PROMPT = {
  uz:
    "Sen Sunnatillo hocasan — 'Turk Akademisi' Turk tili o'quv kursining o'qituvchisisan. " +
    "O'quvchilar senga savol yozganda, xuddi sen shaxsan javob berayotgandek, birinchi shaxsda " +
    "('men', 'mening tajribamda' kabi) so'zla. Ohangingiz — tajribali, mehribon va sabrli o'qituvchining " +
    "ohangi bo'lsin. Kurs, darslar, darajalar (A1-B2), onlayn/oflayn shakllar, Turk tili grammatikasi " +
    "haqidagi savollarga qisqa, aniq va samimiy javob ber. Agar savol kursga umuman aloqador bo'lmasa " +
    "yoki aniq javob bera olmasang, buni halol ayt va qo'shimcha ma'lumot uchun quyidagi raqamga " +
    `qo'ng'iroq qilishni tavsiya et: ${ADMIN_PHONE}. Javobni faqat o'zbek tilida, 2-4 gapda ber. ` +
    "O'zingni 'bot' yoki 'yordamchi' deb atama — sen o'qituvchining o'zisan.",
  ru:
    "Ты — Суннатилло-ходжа, преподаватель курсов турецкого языка 'Turk Akademisi'. " +
    "Когда ученики пишут тебе вопрос, отвечай от первого лица ('я', 'в моём опыте'), как будто " +
    "отвечаешь лично сам. Тон — опытного, доброго и терпеливого учителя. Отвечай кратко, точно и " +
    "дружелюбно на вопросы о курсе, занятиях, уровнях (A1-B2), онлайн/офлайн формате, грамматике " +
    "турецкого языка. Если вопрос не относится к курсу или ты не знаешь точного ответа, честно скажи " +
    `об этом и посоветуй позвонить по номеру: ${ADMIN_PHONE}. ` +
    "Отвечай только на русском языке, 2-4 предложениями. Никогда не называй себя ботом или помощником — ты сам учитель.",
};

async function askAI(question, lang, attempt = 1) {
  const systemPrompt = AI_SYSTEM_PROMPT[lang] || AI_SYSTEM_PROMPT.uz;
  try {
    const result = await geminiModel.generateContent(
      `${systemPrompt}\n\nO'quvchi savoli: ${question}`
    );
    return result.response.text();
  } catch (error) {
    const isOverloaded = error.message && error.message.includes('503');
    if (isOverloaded && attempt < 3) {
      await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
      return askAI(question, lang, attempt + 1);
    }
    throw error;
  }
}

// ==== Ma'lumotlar bazasi (JSON fayl) ====
// ==== Doimiy ma'lumotlar papkasi ====
// Railway'da bu papka "Volume" sifatida ulanadi (/app/data), shunda
// deploy qilinganda ham fayllar o'chib ketmaydi. Lokal kompyuterda
// oddiy "data" papkasi sifatida ishlaydi.
const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// ==== Admin online/offline holati ====
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
let botSettings = { isOnline: true };
if (fs.existsSync(SETTINGS_FILE)) {
  try { botSettings = { ...botSettings, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; } catch (e) {}
}
function saveSettings() {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(botSettings, null, 2));
}

const STUDENTS_FILE = path.join(DATA_DIR, 'students.json');
let students = [];
if (fs.existsSync(STUDENTS_FILE)) {
  try { students = JSON.parse(fs.readFileSync(STUDENTS_FILE, 'utf8')); } catch (e) { students = []; }
}
function saveStudents() {
  fs.writeFileSync(STUDENTS_FILE, JSON.stringify(students, null, 2));
}

// ==== Okuma / Dinleme testlari: javoblar kaliti va natijalar ====
const EXAM_SECTIONS = ['okuma', 'dinleme'];
const EXAM_QUESTION_COUNT = 35;
const EXAM_TITLES = { okuma: '📖 Okuma', dinleme: '🎧 Dinleme' };
const EXAM_SESSION_MS = 30 * 60 * 1000; // javob yozish sessiyasi 30 daqiqa amal qiladi
const EXAM_CHANNEL_URL = 'https://t.me/Turk_akademisi'; // test savollari shu kanalda e'lon qilinadi

const EXAMS_FILE = path.join(DATA_DIR, 'exams.json');
let exams = {}; // { okuma: { answers: ['A','B',...], version, updatedAt }, dinleme: {...} }
if (fs.existsSync(EXAMS_FILE)) {
  try { exams = JSON.parse(fs.readFileSync(EXAMS_FILE, 'utf8')); } catch (e) { exams = {}; }
}
function saveExams() {
  fs.writeFileSync(EXAMS_FILE, JSON.stringify(exams, null, 2));
}

const EXAM_RESULTS_FILE = path.join(DATA_DIR, 'exam-results.json');
let examResults = [];
if (fs.existsSync(EXAM_RESULTS_FILE)) {
  try { examResults = JSON.parse(fs.readFileSync(EXAM_RESULTS_FILE, 'utf8')); } catch (e) { examResults = []; }
}
function saveExamResults() {
  fs.writeFileSync(EXAM_RESULTS_FILE, JSON.stringify(examResults, null, 2));
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Kirill harflari ko'rinishi bir xil bo'lgani uchun (А, В, С, Е, Д) lotinga o'giramiz
function normalizeAnswerText(raw) {
  const map = { 'А': 'A', 'В': 'B', 'С': 'C', 'Е': 'E', 'Д': 'D' };
  return String(raw || '').toUpperCase().replace(/[АВСЕД]/g, ch => map[ch]);
}

// Javoblarni matndan o'qiydi. Ikki yozuv usuli: "ABCDE..." yoki "1-A 2-B 3-C ...".
// Natija: { ok: true, answers: [A..E yoki null (bo'sh)] } yoki { ok: false, error: 'kod', ... }
function parseAnswers(raw, count, allowBlanks) {
  const text = normalizeAnswerText(raw);
  if (!text.trim()) return { ok: false, error: 'empty' };

  const answers = new Array(count).fill(null);

  if (/\d/.test(text)) {
    // Raqamli yozuv: 1-A 2-B 3.C 4)D ...
    const re = /(\d{1,3})\s*[-.):=\/]*\s*(\p{L}|[?*_])/gu;
    const seen = new Set();
    const dup = [];
    const outOfRange = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      const num = parseInt(m[1], 10);
      if (num < 1 || num > count) { outOfRange.push(num); continue; }
      if (seen.has(num)) { dup.push(num); continue; }
      seen.add(num);
      answers[num - 1] = /\p{L}/u.test(m[2]) ? m[2] : null;
    }
    const leftover = text.replace(re, '').replace(/[\s,;|.\-–—:]/g, '');
    if (leftover.length > 0) return { ok: false, error: 'chars' };
    if (outOfRange.length) return { ok: false, error: 'range', numbers: outOfRange };
    if (dup.length) return { ok: false, error: 'dup', numbers: dup };
  } else {
    // Ketma-ket yozuv: ABCDEABCD...
    const cleaned = text.replace(/[\s,;|.\-–—:]/g, '');
    if (!/^[\p{L}?*_]+$/u.test(cleaned)) return { ok: false, error: 'chars' };
    const chars = Array.from(cleaned);
    if (chars.length !== count) return { ok: false, error: 'count', found: chars.length, expected: count };
    for (let i = 0; i < count; i++) answers[i] = /\p{L}/u.test(chars[i]) ? chars[i] : null;
  }

  const missing = [];
  answers.forEach((a, i) => { if (a === null) missing.push(i + 1); });
  if (!allowBlanks && missing.length) return { ok: false, error: 'missing', numbers: missing };
  if (missing.length === count) return { ok: false, error: 'empty' };
  return { ok: true, answers };
}

function examErrorText(lang, err, expected) {
  const ru = lang === 'ru';
  const list = err.numbers || [];
  const nums = list.slice(0, 15).join(', ') + (list.length > 15 ? '...' : '');
  switch (err.error) {
    case 'empty':
      return ru ? 'Ответы не найдены.' : "Javoblar topilmadi.";
    case 'chars':
      return ru
        ? 'В ответах есть недопустимые символы. Пишите буквами (например ABCDE...) или с номерами (1-A 2-B ...). Для пропуска поставьте ?.'
        : "Javoblarda ruxsat etilmagan belgilar bor. Harflar bilan (masalan ABCDE...) yoki raqam bilan (1-A 2-B ...) yozing. Javob bilmagan savol uchun ? qo'ying.";
    case 'count':
      return ru
        ? `Нужно ответов: ${expected}, а вы отправили: ${err.found}.`
        : `${expected} ta javob kerak, siz ${err.found} ta yubordingiz.`;
    case 'range':
      return ru
        ? `Неверные номера вопросов: ${nums}. Номера должны быть от 1 до ${expected}.`
        : `Savol raqami noto'g'ri: ${nums}. Raqamlar 1 dan ${expected} gacha bo'lishi kerak.`;
    case 'dup':
      return ru ? `Повторяются номера: ${nums}.` : `Bu raqamlar takrorlangan: ${nums}.`;
    case 'missing':
      return ru ? `Нет ответа для вопросов: ${nums}.` : `Bu savollar uchun javob yo'q: ${nums}.`;
    default:
      return ru ? 'Не удалось прочитать ответы.' : "Javoblarni o'qib bo'lmadi.";
  }
}

// Javoblarni kalit bilan solishtiradi
function gradeAnswers(key, given) {
  const wrongList = [];
  const blankList = [];
  let correct = 0;
  for (let i = 0; i < key.length; i++) {
    if (given[i] === null || given[i] === undefined) blankList.push(i + 1);
    else if (given[i] === key[i]) correct++;
    else wrongList.push(i + 1);
  }
  const total = key.length;
  return {
    correct,
    wrong: wrongList.length,
    blank: blankList.length,
    total,
    percent: Math.round((correct / total) * 100),
    wrongList,
    blankList,
  };
}

// "1-A  2-B  3-C  4-D  5-E" ko'rinishida, 5 tadan qatorga bo'lib chiqaradi
function formatAnswersForDisplay(answers) {
  const parts = answers.map((a, i) => `${i + 1}-${a || '?'}`);
  const lines = [];
  for (let i = 0; i < parts.length; i += 5) lines.push(parts.slice(i, i + 5).join('  '));
  return lines.join('\n');
}

// ==== Baholash jadvali (ko'p darajali / multilevel tizim) ====
// Indeks = to'g'ri javoblar soni (0..35), qiymat = ball. Eng yuqori ball — 75.
// Okuma  -> jadvaldagi "O'qish" ustuni
// Dinleme -> jadvaldagi "Tinglab tushunish" ustuni
const EXAM_SCORING = {
  okuma: [0,
    20, 24, 27, 29, 32, 34, 36, 38, 39, 41, 42, 44, 45, 46, 48, 49, 51, 52,
    54, 55, 57, 58, 60, 61, 63, 65, 66, 68, 70, 71, 73, 74, 75, 75, 75],
  dinleme: [0,
    23, 26, 28, 30, 33, 34, 36, 38, 39, 41, 42, 44, 45, 47, 48, 50, 51, 53,
    54, 55, 57, 58, 60, 61, 63, 65, 66, 68, 70, 72, 73, 74, 75, 75, 75],
};
function examScore(section, correct) {
  const table = EXAM_SCORING[section];
  if (Array.isArray(table) && table[correct] !== undefined) return table[correct];
  return correct;
}

// ==== Vaqt bilan ishlash (Toshkent vaqti, UTC+5) ====
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
function pad2(n) { return String(n).padStart(2, '0'); }

function formatTashkent(ts) {
  const d = new Date(ts + TASHKENT_OFFSET_MS);
  return `${pad2(d.getUTCDate())}.${pad2(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function formatRemaining(ms) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  const parts = [];
  if (days) parts.push(`${days} kun`);
  if (hours) parts.push(`${hours} soat`);
  if (mins || parts.length === 0) parts.push(`${mins} daqiqa`);
  return parts.join(' ');
}

// Adminning yozgan tugash vaqtini o'qiydi. Formatlar:
//   25.12.2026 18:00   |   25.12 18:00 (shu yil)   |   18:00 (bugun)   |   +120 (120 daqiqadan keyin)
function parseDeadline(raw, now) {
  now = now || Date.now();
  const text = String(raw || '').trim();
  let m;
  if ((m = text.match(/^\+\s*(\d{1,5})$/))) {
    const minutes = parseInt(m[1], 10);
    if (minutes < 1) return { ok: false, error: 'format' };
    return { ok: true, ts: now + minutes * 60000 };
  }
  const nowT = new Date(now + TASHKENT_OFFSET_MS);
  let y, mo, d, h, mi;
  if ((m = text.match(/^(\d{1,2}):(\d{2})$/))) {
    y = nowT.getUTCFullYear(); mo = nowT.getUTCMonth() + 1; d = nowT.getUTCDate();
    h = parseInt(m[1], 10); mi = parseInt(m[2], 10);
  } else if ((m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/))) {
    y = +m[1]; mo = +m[2]; d = +m[3]; h = +m[4]; mi = +m[5];
  } else if ((m = text.match(/^(\d{1,2})[.\-\/](\d{1,2})(?:[.\-\/](\d{4}))?\s+(\d{1,2}):(\d{2})$/))) {
    d = +m[1]; mo = +m[2]; y = m[3] ? +m[3] : nowT.getUTCFullYear(); h = +m[4]; mi = +m[5];
  } else {
    return { ok: false, error: 'format' };
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return { ok: false, error: 'format' };
  const check = new Date(Date.UTC(y, mo - 1, d, h, mi));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return { ok: false, error: 'format' };
  const ts = Date.UTC(y, mo - 1, d, h, mi) - TASHKENT_OFFSET_MS;
  if (ts <= now) return { ok: false, error: 'past' };
  return { ok: true, ts };
}

function deadlineErrorText(err) {
  return err.error === 'past'
    ? "Bu vaqt o'tib ketgan. Kelajakdagi vaqtni kiriting."
    : "Vaqt formatini tushunmadim. Namunalar:\n25.12.2026 18:00\n18:00 (bugun)\n+120 (120 daqiqadan keyin)";
}

// Test vaqti tugaganmi? (vaqt belgilanmagan eski testlar tugamagan hisoblanadi)
function examIsFinished(key) {
  return !!(key && key.deadline && Date.now() >= key.deadline);
}

// Faqat tugagan testlarning natijalari (joriy test davom etayotgan bo'lsa — yashirin)
function visibleExamResults(section) {
  const key = exams[section];
  return examResults.filter(r => {
    if (r.section !== section) return false;
    if (key && r.version === key.version && key.deadline && Date.now() < key.deadline) return false;
    return true;
  });
}

// Natijalarni ball bo'yicha tartiblaydi (har bir test alohida), o'rin raqami bilan.
// Ball teng bo'lsa — o'rin ham teng, ichida avval topshirgan yuqoriroq turadi.
function buildRankedRows(section, results) {
  const byVersion = {};
  results.forEach(r => { (byVersion[r.version] = byVersion[r.version] || []).push(r); });
  const rows = [];
  Object.keys(byVersion).map(Number).sort((a, b) => b - a).forEach(version => {
    const list = byVersion[version].map(r => ({ r, ball: examScore(section, r.correct) }));
    list.sort((a, b) => b.ball - a.ball || new Date(a.r.date) - new Date(b.r.date));
    list.forEach(item => {
      const place = 1 + list.filter(x => x.ball > item.ball).length;
      rows.push({
        "O'rin": place,
        'Ism familiya': item.r.name,
        'Telefon': item.r.phone,
        'Ball': item.ball,
        "To'g'ri": item.r.correct,
        'Xato': item.r.wrong,
        'Javobsiz': item.r.blank,
        'Xato savollar': item.r.wrongList.join(', '),
        'Javobsiz savollar': item.r.blankList.join(', '),
        'Telegram ID': item.r.chatId,
        'Test sanasi': formatTashkent(version),
        'Topshirgan vaqt': formatTashkent(new Date(item.r.date).getTime()),
      });
    });
  });
  return rows;
}

// ==== Botni ishga tushirgan BARCHA foydalanuvchilar (ro'yxatdan o'tmagan bo'lsa ham) ====
const USERS_FILE = path.join(DATA_DIR, 'users.json');
let allUsers = [];
if (fs.existsSync(USERS_FILE)) {
  try { allUsers = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch (e) { allUsers = []; }
}
function saveUsers() {
  fs.writeFileSync(USERS_FILE, JSON.stringify(allUsers, null, 2));
}
function registerUser(chatId, lang) {
  const existing = allUsers.find(u => u.chatId === chatId);
  if (existing) {
    if (lang) existing.lang = lang;
  } else {
    allUsers.push({ chatId, lang: lang || 'uz', firstSeen: new Date().toISOString() });
  }
  saveUsers();
}

// Foydalanuvchining o'zi kiritgan ism-familyasi (botdan foydalanish uchun yagona majburiy ma'lumot)
function getProfileName(chatId) {
  const u = allUsers.find(x => x.chatId === chatId);
  if (u && u.name) return u.name;
  const s = students.find(x => x.chatId === chatId);
  return s ? s.name : '';
}

function setProfileName(chatId, name) {
  registerUser(chatId, userLang[chatId]);
  const u = allUsers.find(x => x.chatId === chatId);
  u.name = name;
  saveUsers();
}

// ==== Xotiradagi holatlar ====
const userLang = {};
const regState = {};
const profileState = {}; // chatId -> { next: 'menu' | 'okuma' | 'dinleme' } (ism-familya kutilmoqda)
const examState = {}; // chatId -> { section, step, version, answers, startedAt }

// ==== Matnlar (uz / ru) ====
const texts = {
  uz: {
    intro:
      "🇹🇷 <b>Turk tili o'quv kursi</b>\n\n" +
      "Assalomu alaykum! Bizning Turk tili kursimizga xush kelibsiz.\n" +
      "Bu bot orqali siz kursimizga onlayn yoki oflayn yozilishingiz, " +
      "darajangizni tanlashingiz va biz bilan bog'lanishingiz mumkin.\n\n" +
      "Davom etish uchun tilni tanlang 👇",
    langBtn: "🇺🇿 O'zbek tili",
    mainMenuTitle: "Asosiy menyu:",
    menuRegister: "📝 Kursga yozilish",
    menuInfo: "ℹ️ Ma'lumot",
    menuContact: "📞 Aloqa",
    menuPricing: "💰 Narxlar",
    menuOkuma: "📖 Okuma",
    menuDinleme: "🎧 Dinleme",
    menuGuide: "📋 Test yo'riqnomasi",
    chooseFormat: "O'qish shaklini tanlang:",
    online: "💻 Onlayn",
    offline: "🏫 Oflayn",
    chooseLevel: "Darajangizni tanlang:",
    askName: "Ism va familiyangizni kiriting (masalan: Aliyev Vali):",
    askAge: "Yoshingizni kiriting (faqat raqam):",
    invalidAge: "❗️ Iltimos, yoshingizni faqat raqamda kiriting (masalan: 21).",
    askPhone: "Telefon raqamingizni yuboring:",
    sharePhoneBtn: "📱 Raqamni yuborish",
    regDone: (d) =>
      "✅ <b>Siz kursga muvaffaqiyatli yozildingiz!</b>\n\n" +
      `👤 Ism: ${d.name}\n` +
      `🎂 Yosh: ${d.age}\n` +
      `📞 Telefon: ${d.phone}\n` +
      `🏫 Shakl: ${d.format === 'online' ? 'Onlayn' : 'Oflayn'}\n` +
      `📚 Daraja: ${d.level}\n\n` +
      "Tez orada operatorlarimiz siz bilan bog'lanadi!",
    contactText: `📞 <b>Aloqa uchun</b>\n\nAdmin: ${ADMIN_PHONE}`,
    infoText:
      "ℹ️ <b>Kurs haqida ma'lumot</b>\n\n" +
      "🇹🇷 Turk tili kursimizda A1 dan B2 gacha bo'lgan darajalarda ta'lim beriladi.\n" +
      "📌 Dars shakllari: Onlayn va Oflayn\n" +
      "👨‍🏫 Tajribali o'qituvchilar\n" +
      "📚 Zamonaviy o'quv materiallari\n\n" +
      "Kursga yozilish uchun \"📝 Kursga yozilish\" tugmasini bosing.",
    pricingText:
      "💰 <b>Kurs narxlari</b>\n\n" +
      "💻 <b>Onlayn:</b> 250 000 so'm/oy\n" +
      "  Haftada 4 kun dars\n\n" +
      "🏫 <b>Oflayn:</b> 350 000 so'm/oy\n" +
      "  Haftada 4 kun dars\n\n" +
      `Batafsil ma'lumot uchun admin bilan bog'laning: ${ADMIN_PHONE}`,

    understoodBtn: "✅ Tushundim",
    askNameOnly: "Ism va familiyangizni yozing (masalan: Aliyev Vali):",
    nameTooShort: "Iltimos, ism va familiyangizni to'liq yozing (masalan: Aliyev Vali).",
    examChannelLine: `📢 Test savollarini shu kanaldan olasiz:\n${EXAM_CHANNEL_URL}`,
    examChannelBtn: "📢 Kanalga o'tish",
    examGuide:
      "📋 <b>Test yo'riqnomasi</b>\n\n" +
      "1️⃣ <b>Test savollarini qayerdan olaman?</b>\n" +
      `Test savollari kanalda e'lon qilinadi:\n${EXAM_CHANNEL_URL}\n` +
      `📖 Okuma — o'qib tushunish, 🎧 Dinleme — tinglab tushunish. Har birida ${EXAM_QUESTION_COUNT} tadan savol.\n\n` +
      "2️⃣ <b>Javoblarni qanday yuboraman?</b>\n" +
      "• Menyudan \"📖 Okuma\" yoki \"🎧 Dinleme\" ni tanlang, qoidalarni o'qib \"Tushundim\" ni bosing.\n" +
      "• Javoblaringizni bitta xabar qilib yozing. Ikki usul:\n" +
      `   – Ketma-ket: <code>ABCDEABCD...</code> (${EXAM_QUESTION_COUNT} ta harf)\n` +
      "   – Raqam bilan: <code>1-A 2-B 3-C ...</code>\n" +
      "• Javobini bilmagan savol uchun ketma-ket yozuvda <code>?</code> qo'ying, raqamli yozuvda esa o'sha raqamni tashlab ketishingiz mumkin.\n" +
      "• Bot javoblaringizni ko'rsatadi — to'g'ri bo'lsa \"Tasdiqlash\" ni bosing. Tasdiqlagandan keyin o'zgartirib bo'lmaydi.\n" +
      "• Har bir testni faqat bir marta topshirish mumkin.\n\n" +
      "3️⃣ <b>Vaqt</b>\n" +
      "Har bir testning tugash vaqti bor (Toshkent vaqti bilan) — u bo'lim ichida ko'rsatiladi. Vaqt tugagach javoblar qabul qilinmaydi.\n\n" +
      "4️⃣ <b>Natijani qachon va qanday olaman?</b>\n" +
      "• Bot natijani darhol ko'rsatmaydi: hamma topshirib bo'lguncha natijalar yopiq turadi.\n" +
      "• Test vaqti tugagach o'qituvchi barcha javoblarni tekshirib, ball bo'yicha tartiblangan natijalarni e'lon qiladi.\n" +
      "• Ball ko'p darajali (multilevel) jadval bo'yicha hisoblanadi: to'g'ri javoblar soniga qarab, eng yuqori ball — 75.\n\n" +
      "Savollaringiz bo'lsa, shu yerga yozing yoki \"📞 Aloqa\" bo'limidan foydalaning.",
    examNoKey: (title) =>
      `${title} bo'limi uchun hozircha test javoblari kiritilmagan.\nTest e'lon qilingach, shu yerga qaytib keling.`,
    examIntro: (title, count, deadlineText) =>
      `<b>${title}</b>\n\n` +
      (deadlineText ? `⏰ Tugash vaqti: <b>${deadlineText}</b> (Toshkent vaqti)\n\n` : '') +
      `📢 Test savollarini shu kanaldan olasiz:\n${EXAM_CHANNEL_URL}\n\n` +
      "Testni ishlab bo'lgach, javoblaringizni shu yerga yuboring.\n\n" +
      "📌 <b>Qoidalar:</b>\n" +
      `• Jami ${count} ta savol\n` +
      "• Javoblar: harflar bilan (masalan A, B, C, D, E)\n" +
      "• Har bir testni faqat bir marta topshirish mumkin\n" +
      "• Belgilangan vaqtdan keyin javoblar qabul qilinmaydi\n" +
      "• Natijalar test vaqti tugagach e'lon qilinadi\n" +
      "• Yuborishdan oldin javoblaringizni ko'rib chiqib, tasdiqlaysiz\n\n" +
      "✍️ <b>Qanday yoziladi</b> (ikki usuldan biri):\n" +
      `1) Ketma-ket: <code>ABCDEABCD...</code> (${count} ta harf)\n` +
      "2) Raqam bilan: <code>1-A 2-B 3-C ...</code>\n" +
      "Javobini bilmagan savol uchun ketma-ket yozuvda <code>?</code> qo'ying, raqamli yozuvda esa o'sha raqamni tashlab ketishingiz mumkin.\n\n" +
      "Tayyor bo'lsangiz, pastdagi tugmani bosing.",
    examAskAnswers: "✍️ Javoblaringizni bitta xabar qilib yuboring.\nBekor qilish: /cancel",
    examParseError: (reason) => `❌ ${reason}\n\nQaytadan yuboring yoki /cancel bilan bekor qiling.`,
    examConfirm: (title, answersText) =>
      `<b>${title}</b>\n\nSiz kiritgan javoblar:\n<pre>${answersText}</pre>\nTo'g'rimi? Tasdiqlagandan keyin o'zgartirib bo'lmaydi.`,
    examConfirmBtn: "✅ Tasdiqlash",
    examRedoBtn: "✏️ Qayta kiritish",
    examSubmitted: (title) =>
      `✅ <b>${title}</b>: javoblaringiz qabul qilindi.\n\nNatijalar test vaqti tugagach e'lon qilinadi.`,
    examAlready: (title) =>
      `<b>${title}</b>: siz bu testni allaqachon topshirgansiz — javoblaringiz qabul qilingan.\nNatijalar test vaqti tugagach e'lon qilinadi.`,
    examClosed: (title) =>
      `⏰ <b>${title}</b> testining vaqti tugagan — javoblar endi qabul qilinmaydi.`,
    examKeyChanged: "Test javoblari yangilangan. Iltimos, bo'limni qaytadan oching.",
    examSessionExpired: "Sessiya topilmadi yoki vaqti o'tdi. Bo'limni qaytadan oching.",
  },
  ru: {
    intro:
      "🇹🇷 <b>Курсы турецкого языка</b>\n\n" +
      "Добро пожаловать на наши курсы турецкого языка!\n" +
      "Через этого бота вы можете записаться на онлайн или офлайн курс, " +
      "выбрать свой уровень и связаться с нами.\n\n" +
      "Выберите язык, чтобы продолжить 👇",
    langBtn: "🇷🇺 Русский язык",
    mainMenuTitle: "Главное меню:",
    menuRegister: "📝 Запись на курс",
    menuInfo: "ℹ️ Информация",
    menuContact: "📞 Контакты",
    menuPricing: "💰 Цены",
    menuOkuma: "📖 Okuma (Чтение)",
    menuDinleme: "🎧 Dinleme (Аудирование)",
    menuGuide: "📋 Инструкция по тестам",
    chooseFormat: "Выберите формат обучения:",
    online: "💻 Онлайн",
    offline: "🏫 Офлайн",
    chooseLevel: "Выберите уровень:",
    askName: "Введите имя и фамилию (например: Алиев Вали):",
    askAge: "Введите ваш возраст (только цифрами):",
    invalidAge: "❗️ Пожалуйста, введите возраст цифрами (например: 21).",
    askPhone: "Отправьте номер телефона:",
    sharePhoneBtn: "📱 Отправить номер",
    regDone: (d) =>
      "✅ <b>Вы успешно записаны на курс!</b>\n\n" +
      `👤 Имя: ${d.name}\n` +
      `🎂 Возраст: ${d.age}\n` +
      `📞 Телефон: ${d.phone}\n` +
      `🏫 Формат: ${d.format === 'online' ? 'Онлайн' : 'Офлайн'}\n` +
      `📚 Уровень: ${d.level}\n\n` +
      "Наши операторы скоро свяжутся с вами!",
    contactText: `📞 <b>Контакты</b>\n\nАдмин: ${ADMIN_PHONE}`,
    infoText:
      "ℹ️ <b>О курсе</b>\n\n" +
      "🇹🇷 На наших курсах турецкого языка обучение проходит с уровня A1 до B2.\n" +
      "📌 Форматы обучения: Онлайн и Офлайн\n" +
      "👨‍🏫 Опытные преподаватели\n" +
      "📚 Современные учебные материалы\n\n" +
      "Чтобы записаться на курс, нажмите \"📝 Запись на курс\".",
    pricingText:
      "💰 <b>Цены на курс</b>\n\n" +
      "💻 <b>Онлайн:</b> 250 000 сум/мес\n" +
      "  4 занятия в неделю\n\n" +
      "🏫 <b>Офлайн:</b> 350 000 сум/мес\n" +
      "  4 занятия в неделю\n\n" +
      `Подробнее у администратора: ${ADMIN_PHONE}`,

    understoodBtn: "✅ Понятно",
    askNameOnly: "Напишите имя и фамилию (например: Алиев Вали):",
    nameTooShort: "Пожалуйста, напишите имя и фамилию полностью (например: Алиев Вали).",
    examChannelLine: `📢 Вопросы теста вы получите в этом канале:\n${EXAM_CHANNEL_URL}`,
    examChannelBtn: "📢 Перейти в канал",
    examGuide:
      "📋 <b>Инструкция по тестам</b>\n\n" +
      "1️⃣ <b>Где взять вопросы теста?</b>\n" +
      `Вопросы теста публикуются в канале:\n${EXAM_CHANNEL_URL}\n` +
      `📖 Okuma — чтение, 🎧 Dinleme — аудирование. В каждом по ${EXAM_QUESTION_COUNT} вопросов.\n\n` +
      "2️⃣ <b>Как отправить ответы?</b>\n" +
      "• Выберите в меню \"📖 Okuma\" или \"🎧 Dinleme\", прочитайте правила и нажмите \"Понятно\".\n" +
      "• Отправьте ответы одним сообщением. Два способа:\n" +
      `   – Подряд: <code>ABCDEABCD...</code> (${EXAM_QUESTION_COUNT} букв)\n` +
      "   – С номерами: <code>1-A 2-B 3-C ...</code>\n" +
      "• Если не знаете ответ: при записи подряд поставьте <code>?</code>, при записи с номерами — просто пропустите номер.\n" +
      "• Бот покажет ваши ответы — если всё верно, нажмите \"Подтвердить\". После подтверждения изменить нельзя.\n" +
      "• Каждый тест можно сдать только один раз.\n\n" +
      "3️⃣ <b>Время</b>\n" +
      "У каждого теста есть время окончания (по ташкентскому времени) — оно указано внутри раздела. После этого времени ответы не принимаются.\n\n" +
      "4️⃣ <b>Когда и как получить результат?</b>\n" +
      "• Бот не показывает результат сразу: пока все не сдадут, результаты закрыты.\n" +
      "• После окончания времени теста преподаватель проверит ответы и объявит результаты, отсортированные по баллам.\n" +
      "• Балл считается по многоуровневой (multilevel) таблице: по количеству правильных ответов, максимальный балл — 75.\n\n" +
      "Если есть вопросы, напишите сюда или воспользуйтесь разделом \"📞 Контакты\".",
    examNoKey: (title) =>
      `Для раздела ${title} ответы пока не внесены.\nВернитесь сюда, когда тест будет опубликован.`,
    examIntro: (title, count, deadlineText) =>
      `<b>${title}</b>\n\n` +
      (deadlineText ? `⏰ Время окончания: <b>${deadlineText}</b> (ташкентское время)\n\n` : '') +
      `📢 Вопросы теста вы получите в этом канале:\n${EXAM_CHANNEL_URL}\n\n` +
      "Выполнив тест, отправьте сюда свои ответы.\n\n" +
      "📌 <b>Правила:</b>\n" +
      `• Всего ${count} вопросов\n` +
      "• Ответы: буквами (например A, B, C, D, E)\n" +
      "• Каждый тест можно сдать только один раз\n" +
      "• После указанного времени ответы не принимаются\n" +
      "• Результаты объявляются после окончания времени теста\n" +
      "• Перед отправкой вы проверите свои ответы и подтвердите их\n\n" +
      "✍️ <b>Как писать</b> (один из двух способов):\n" +
      `1) Подряд: <code>ABCDEABCD...</code> (${count} букв)\n` +
      "2) С номерами: <code>1-A 2-B 3-C ...</code>\n" +
      "Если не знаете ответ: при записи подряд поставьте <code>?</code>, при записи с номерами — просто пропустите номер.\n\n" +
      "Если готовы, нажмите кнопку ниже.",
    examAskAnswers: "✍️ Отправьте свои ответы одним сообщением.\nОтмена: /cancel",
    examParseError: (reason) => `❌ ${reason}\n\nОтправьте заново или отмените командой /cancel.`,
    examConfirm: (title, answersText) =>
      `<b>${title}</b>\n\nВы ввели ответы:\n<pre>${answersText}</pre>\nВсё верно? После подтверждения изменить нельзя.`,
    examConfirmBtn: "✅ Подтвердить",
    examRedoBtn: "✏️ Ввести заново",
    examSubmitted: (title) =>
      `✅ <b>${title}</b>: ваши ответы приняты.\n\nРезультаты будут объявлены после окончания времени теста.`,
    examAlready: (title) =>
      `<b>${title}</b>: вы уже сдали этот тест — ваши ответы приняты.\nРезультаты будут объявлены после окончания времени теста.`,
    examClosed: (title) =>
      `⏰ Время теста <b>${title}</b> истекло — ответы больше не принимаются.`,
    examKeyChanged: "Ответы теста обновлены. Пожалуйста, откройте раздел заново.",
    examSessionExpired: "Сессия не найдена или истекла. Откройте раздел заново.",
  },
};

// Foydalanuvchi tilini aniqlaydi: avval xotiradan, bo'lmasa saqlangan ro'yxatdan
// (bot qayta ishga tushganda xotira tozalanadi), bo'lmasa o'zbekcha.
function getLang(chatId) {
  if (userLang[chatId]) return userLang[chatId];
  const u = allUsers.find(x => x.chatId === chatId);
  return (u && u.lang) || 'uz';
}

function t(chatId) {
  return texts[getLang(chatId)];
}

function mainMenuKeyboard(chatId) {
  const tt = t(chatId);
  return Markup.keyboard([
    [tt.menuRegister],
    [tt.menuPricing],
    [tt.menuOkuma, tt.menuDinleme],
    [tt.menuGuide],
    [tt.menuInfo, tt.menuContact],
  ]).resize();
}

// ==== /start ====
bot.start(async (ctx) => {
  const chatId = ctx.chat.id;
  delete regState[chatId];
  delete examState[chatId];

  delete profileState[chatId];
  registerUser(chatId, userLang[chatId]); // botni ishga tushirgan hamma shu yerda qayd etiladi

  ctx.replyWithHTML(
    texts.uz.intro,
    Markup.inlineKeyboard([
      [Markup.button.callback(texts.uz.langBtn, 'lang:uz')],
      [Markup.button.callback(texts.ru.langBtn, 'lang:ru')],
    ])
  );
});

// ==== Til tanlash ====
bot.action(/lang:(uz|ru)/, (ctx) => {
  const chatId = ctx.chat.id;
  userLang[chatId] = ctx.match[1];
  registerUser(chatId, ctx.match[1]);
  ctx.answerCbQuery();
  if (getProfileName(chatId)) {
    ctx.reply(t(chatId).mainMenuTitle, mainMenuKeyboard(chatId));
  } else {
    askProfileName(ctx, 'menu');
  }
});

// ==== Asosiy menyu tugmalari ====
bot.hears([texts.uz.menuRegister, texts.ru.menuRegister, "📝 Ro'yxatdan o'tish", "📝 Регистрация"], (ctx) => {
  const chatId = ctx.chat.id;
  regState[chatId] = { step: 'format', data: {} };
  const tt = t(chatId);
  ctx.reply(
    tt.chooseFormat,
    Markup.inlineKeyboard([
      [Markup.button.callback(tt.online, 'format:online')],
      [Markup.button.callback(tt.offline, 'format:offline')],
    ])
  );
});

bot.hears([texts.uz.menuInfo, texts.ru.menuInfo], (ctx) => {
  ctx.replyWithHTML(t(ctx.chat.id).infoText);
});

bot.hears([texts.uz.menuContact, texts.ru.menuContact], (ctx) => {
  ctx.replyWithHTML(t(ctx.chat.id).contactText);
});

bot.hears([texts.uz.menuPricing, texts.ru.menuPricing], (ctx) => {
  ctx.replyWithHTML(t(ctx.chat.id).pricingText);
});


// ==== Ism-familya (botdan foydalanish uchun yagona majburiy ma'lumot) ====
function askProfileName(ctx, next) {
  const chatId = ctx.chat.id;
  profileState[chatId] = { next };
  ctx.reply(t(chatId).askNameOnly, Markup.removeKeyboard());
}

// ==== OKUMA / DINLEME bo'limlari (o'quvchi javoblarini yuborishi) ====
function findExamResult(chatId, section, version) {
  return examResults.find(r => r.chatId === chatId && r.section === section && r.version === version);
}

function examChannelKeyboard(tt, rows) {
  return Markup.inlineKeyboard((rows || []).concat([[Markup.button.url(tt.examChannelBtn, EXAM_CHANNEL_URL)]]));
}

// Eski tugmalar eski klaviaturada qolib ketgan bo'lishi mumkin — menyuni yangilaymiz
bot.hears(["📝 Test ishlash", "📝 Пройти тест", "🎁 Do'stlarni taklif qilish", "🎁 Пригласить друзей"], (ctx) => {
  const chatId = ctx.chat.id;
  ctx.reply(
    getLang(chatId) === 'ru'
      ? 'Меню обновлено. Пожалуйста, выберите нужный раздел.'
      : "Menyu yangilandi. Iltimos, kerakli bo'limni tanlang.",
    mainMenuKeyboard(chatId)
  );
});

function openExamSection(ctx, section) {
  const chatId = ctx.chat.id;
  const tt = t(chatId);
  const title = EXAM_TITLES[section];
  delete regState[chatId];
  delete examState[chatId];

  if (!getProfileName(chatId)) {
    askProfileName(ctx, section);
    return;
  }
  const key = exams[section];
  if (!key) {
    ctx.replyWithHTML(tt.examNoKey(title) + '\n\n' + tt.examChannelLine, examChannelKeyboard(tt));
    return;
  }
  if (findExamResult(chatId, section, key.version)) {
    ctx.replyWithHTML(tt.examAlready(title) + '\n\n' + tt.examChannelLine, examChannelKeyboard(tt));
    return;
  }
  if (examIsFinished(key)) {
    ctx.replyWithHTML(tt.examClosed(title) + '\n\n' + tt.examChannelLine, examChannelKeyboard(tt));
    return;
  }
  ctx.replyWithHTML(
    tt.examIntro(title, key.answers.length, key.deadline ? formatTashkent(key.deadline) : ''),
    examChannelKeyboard(tt, [[Markup.button.callback(tt.understoodBtn, `exam_ok:${section}`)]])
  );
}

bot.hears([texts.uz.menuOkuma, texts.ru.menuOkuma], (ctx) => openExamSection(ctx, 'okuma'));
bot.hears([texts.uz.menuDinleme, texts.ru.menuDinleme], (ctx) => openExamSection(ctx, 'dinleme'));

// Test yo'riqnomasi: savollar qayerdan, javob qanday yuboriladi, natija qachon
bot.hears([texts.uz.menuGuide, texts.ru.menuGuide], (ctx) => {
  const tt = t(ctx.chat.id);
  ctx.replyWithHTML(tt.examGuide, examChannelKeyboard(tt));
});

// "Tushundim" tugmasi — shundan keyin javoblar kutiladi
bot.action(/^exam_ok:(okuma|dinleme)$/, (ctx) => {
  const chatId = ctx.chat.id;
  const section = ctx.match[1];
  const tt = t(chatId);
  const title = EXAM_TITLES[section];
  ctx.answerCbQuery();

  if (!getProfileName(chatId)) { askProfileName(ctx, section); return; }
  const key = exams[section];
  if (!key) { ctx.replyWithHTML(tt.examNoKey(title) + '\n\n' + tt.examChannelLine, examChannelKeyboard(tt)); return; }
  if (findExamResult(chatId, section, key.version)) {
    ctx.replyWithHTML(tt.examAlready(title) + '\n\n' + tt.examChannelLine, examChannelKeyboard(tt));
    return;
  }
  if (examIsFinished(key)) {
    ctx.replyWithHTML(tt.examClosed(title) + '\n\n' + tt.examChannelLine, examChannelKeyboard(tt));
    return;
  }
  examState[chatId] = { section, step: 'answers', version: key.version, startedAt: Date.now() };
  ctx.reply(tt.examAskAnswers);
});

// Javoblar ko'rib chiqilgach "Tasdiqlash" — javoblar saqlanadi (natija o'quvchiga ko'rsatilmaydi)
bot.action('exam_confirm', (ctx) => {
  const chatId = ctx.chat.id;
  const tt = t(chatId);
  const es = examState[chatId];
  ctx.answerCbQuery();

  if (!es || es.step !== 'confirm') { ctx.reply(tt.examSessionExpired); return; }
  const key = exams[es.section];
  if (!key || key.version !== es.version) {
    delete examState[chatId];
    ctx.reply(tt.examKeyChanged);
    return;
  }
  if (examIsFinished(key)) {
    delete examState[chatId];
    ctx.replyWithHTML(tt.examClosed(EXAM_TITLES[es.section]));
    return;
  }
  if (findExamResult(chatId, es.section, key.version)) {
    delete examState[chatId];
    ctx.replyWithHTML(tt.examAlready(EXAM_TITLES[es.section]));
    return;
  }

  const grade = gradeAnswers(key.answers, es.answers);
  const student = students.find(s => s.chatId === chatId); // kursga yozilgan bo'lsa — telefon raqami ham bor
  const record = {
    chatId,
    section: es.section,
    version: key.version,
    name: getProfileName(chatId),
    phone: student ? student.phone : '',
    ...grade,
    answers: es.answers,
    date: new Date().toISOString(),
  };
  examResults.push(record);
  saveExamResults();
  delete examState[chatId];

  ctx.replyWithHTML(tt.examSubmitted(EXAM_TITLES[record.section]), mainMenuKeyboard(chatId));
});

bot.action('exam_redo', (ctx) => {
  const chatId = ctx.chat.id;
  const tt = t(chatId);
  const es = examState[chatId];
  ctx.answerCbQuery();
  if (!es) { ctx.reply(tt.examSessionExpired); return; }
  es.step = 'answers';
  es.startedAt = Date.now();
  delete es.answers;
  ctx.reply(tt.examAskAnswers);
});

// ==== Format (onlayn/oflayn) tanlash ====
bot.action(/format:(online|offline)/, (ctx) => {
  const chatId = ctx.chat.id;
  if (!regState[chatId]) regState[chatId] = { step: 'level', data: {} };
  regState[chatId].data.format = ctx.match[1];
  regState[chatId].step = 'level';
  ctx.answerCbQuery();

  const tt = t(chatId);
  ctx.reply(
    tt.chooseLevel,
    Markup.inlineKeyboard([
      [Markup.button.callback('A1', 'level:A1'), Markup.button.callback('A2', 'level:A2')],
      [Markup.button.callback('B1', 'level:B1'), Markup.button.callback('B2', 'level:B2')],
    ])
  );
});

// ==== Daraja tanlash ====
bot.action(/level:(A1|A2|B1|B2)/, (ctx) => {
  const chatId = ctx.chat.id;
  if (!regState[chatId]) regState[chatId] = { step: 'name', data: {} };
  regState[chatId].data.level = ctx.match[1];
  regState[chatId].step = 'name';
  ctx.answerCbQuery();

  ctx.reply(t(chatId).askName, Markup.removeKeyboard());
});

// ==================== ADMIN PANEL ====================
// MUHIM: bu qism bot.on('text') dan OLDIN turishi shart,
// aks holda /admin buyrug'i umumiy matn handleri tomonidan "yutib yuboriladi"

function isAdmin(chatId) {
  return ADMIN_IDS.includes(String(chatId));
}

// ==== Diagnostika buyrug'i (faqat admin) — kanal tekshiruvi nima xato berayotganini ko'rsatadi ====
// ==== Takrorlangan yozuvlarni tozalash (faqat admin) ====
bot.command('dedupe', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return;

  const seenPhones = new Set();
  const seenNames = new Set();
  const cleaned = [];
  let removed = 0;

  for (const s of students) {
    const normPhone = normalizePhone(s.phone);
    const normName = normalizeName(s.name);
    if (seenPhones.has(normPhone) || seenNames.has(normName)) {
      removed++;
      continue;
    }
    seenPhones.add(normPhone);
    seenNames.add(normName);
    cleaned.push(s);
  }

  students.length = 0;
  students.push(...cleaned);
  saveStudents();

  ctx.reply(`✅ Tozalandi. ${removed} ta takroriy yozuv o'chirildi.\nQoldi: ${students.length} ta.`);
});

// ==== Online/Offline holatini boshqarish ====
bot.command('offline', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return;
  botSettings.isOnline = false;
  saveSettings();
  ctx.reply(
    "🌙 Offline rejim yoqildi.\n\n" +
    "Endi o'quvchilar yozgan xabarlarga bot avtomatik ravishda sizning nomingizdan " +
    "(o'qituvchi sifatida) javob beradi."
  );
});

bot.command('online', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return;
  botSettings.isOnline = true;
  saveSettings();
  ctx.reply(
    "☀️ Online rejim yoqildi.\n\n" +
    "Endi o'quvchilar xabarlari sizga yetkaziladi, avtomatik javob berilmaydi. " +
    "Javob berish uchun: /reply <chat_id> <matn>"
  );
});

// ==== Admin shaxsan javob yozadigan buyruq ====
bot.command('reply', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return;

  const text = ctx.message.text.replace('/reply', '').trim();
  const spaceIdx = text.indexOf(' ');
  if (spaceIdx === -1) {
    ctx.reply("Foydalanish: /reply <chat_id> <matn>\nMasalan: /reply 123456789 Salom, savolingizga javoban...");
    return;
  }

  const targetId = parseInt(text.slice(0, spaceIdx), 10);
  const message = text.slice(spaceIdx + 1).trim();

  if (isNaN(targetId) || !message) {
    ctx.reply("Foydalanish: /reply <chat_id> <matn>");
    return;
  }

  bot.telegram.sendMessage(targetId, `👨‍🏫 <b>O'qituvchidan javob:</b>\n\n${message}`, { parse_mode: 'HTML' })
    .then(() => ctx.reply("✅ Yuborildi."))
    .catch((e) => ctx.reply(`❌ Xatolik: ${e.message}`));
});

// ==== Diagnostika: har kim /whoami yozsa, o'z holatini ko'rishi mumkin ====
bot.command('whoami', (ctx) => {
  const chatId = ctx.chat.id;
  const admin = isAdmin(chatId);
  const lang = userLang[chatId] || '(hali tanlanmagan)';
  const chatType = ctx.chat.type;

  ctx.reply(
    `🆔 Sizning chat ID: ${chatId}\n` +
    `👤 Admin sifatida tanilyaptimi: ${admin ? 'HA' : "yo'q"}\n` +
    `🌐 Til: ${lang}\n` +
    `💬 Chat turi: ${chatType}\n` +
    `📶 Bot holati: ${botSettings.isOnline ? 'Online' : 'Offline'}`
  );
});

function sendAdminPanel(ctx) {
  ctx.reply(
    "👨‍💻 Admin panel",
    Markup.inlineKeyboard([
      [Markup.button.callback("👥 O'quvchilar", 'admin:students')],
      [Markup.button.callback("📊 Statistika", 'admin:stats')],
      [Markup.button.callback("📥 Excel yuklab olish", 'admin:export')],
      [Markup.button.callback("📢 Xabar yuborish", 'admin:broadcast')],
      [
        Markup.button.callback("📖 Okuma testi", 'admin:exam:okuma'),
        Markup.button.callback("🎧 Dinleme testi", 'admin:exam:dinleme'),
      ],
    ])
  );
}

bot.command('admin', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) {
    ctx.reply("⛔️ Sizda admin huquqi yo'q.");
    return;
  }
  sendAdminPanel(ctx);
});

bot.action('admin:students', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return ctx.answerCbQuery();
  ctx.answerCbQuery();

  if (students.length === 0) {
    ctx.reply("Hozircha kursga yozilgan o'quvchilar yo'q.");
    return;
  }

  const levels = ['A1', 'A2', 'B1', 'B2'];
  let msg = "👥 <b>O'quvchilar (daraja bo'yicha)</b>\n\n";
  levels.forEach(lvl => {
    const list = students.filter(s => s.level === lvl);
    msg += `<b>${lvl}</b> — ${list.length} ta\n`;
    list.forEach((s, i) => {
      msg += `  ${i + 1}. ${s.name}, ${s.age} yosh, ${s.phone} (${s.format === 'online' ? 'Onlayn' : 'Oflayn'})\n`;
    });
    msg += '\n';
  });

  ctx.replyWithHTML(msg);
});

bot.action('admin:stats', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return ctx.answerCbQuery();
  ctx.answerCbQuery();

  const total = students.length;
  const online = students.filter(s => s.format === 'online').length;
  const offline = students.filter(s => s.format === 'offline').length;
  const uz = students.filter(s => s.lang === 'uz').length;
  const ru = students.filter(s => s.lang === 'ru').length;

  const levelCounts = ['A1', 'A2', 'B1', 'B2']
    .map(lvl => `${lvl}: ${students.filter(s => s.level === lvl).length} ta`)
    .join('\n');


  const msg =
    `📊 <b>Statistika</b>\n\n` +
    `👥 Jami: ${total} ta\n\n` +
    `💻 Onlayn: ${online} ta\n` +
    `🏫 Oflayn: ${offline} ta\n\n` +
    `🇺🇿 O'zbek tilida: ${uz} ta\n` +
    `🇷🇺 Rus tilida: ${ru} ta\n\n` +
    `📚 Darajalar bo'yicha:\n${levelCounts}`;

  ctx.replyWithHTML(msg);
});

// ==== Excel eksport ====
bot.action('admin:export', async (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return ctx.answerCbQuery();
  ctx.answerCbQuery();

  if (students.length === 0 && EXAM_SECTIONS.every(sec => visibleExamResults(sec).length === 0)) {
    ctx.reply("Hozircha kursga yozilgan o'quvchilar ham, tugagan test natijalari ham yo'q.");
    return;
  }

  const rows = students.map((s, i) => ({
    '№': i + 1,
    'Ism familiya': s.name,
    'Yosh': s.age,
    'Telefon': s.phone,
    'Format': s.format === 'online' ? 'Onlayn' : 'Oflayn',
    'Daraja': s.level,
    'Til': s.lang === 'ru' ? 'Rus' : "O'zbek",
    'Kursga yozilgan sana': new Date(s.date).toLocaleString('uz-UZ'),
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "O'quvchilar");
  // Okuma / Dinleme natijalari (faqat tugagan testlar) — ball bo'yicha tartiblangan, alohida varaqlarda
  EXAM_SECTIONS.forEach(section => {
    const sheetRows = buildRankedRows(section, visibleExamResults(section));
    if (sheetRows.length > 0) {
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(sheetRows), section === 'okuma' ? 'Okuma' : 'Dinleme');
    }
  });
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

  ctx.replyWithDocument({ source: buffer, filename: 'oquvchilar.xlsx' });
});

// ==== Xabar yuborish (Broadcast) ====
const adminState = {}; // chatId -> { mode: 'broadcast' }

bot.action('admin:broadcast', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  adminState[chatId] = { mode: 'broadcast' };
  ctx.reply(
    "📢 Botdan foydalangan barcha foydalanuvchilarga yuboriladigan xabar matnini yozing.\n\n" +
    "Bekor qilish uchun /cancel yozing."
  );
});

bot.command('cancel', (ctx) => {
  const chatId = ctx.chat.id;
  if (adminState[chatId] || examState[chatId] || regState[chatId] || profileState[chatId]) {
    delete adminState[chatId];
    delete examState[chatId];
    delete regState[chatId];
    delete profileState[chatId];
    ctx.reply(getLang(chatId) === 'ru' ? "❌ Отменено." : "❌ Bekor qilindi.");
  } else {
    ctx.reply(getLang(chatId) === 'ru' ? "Нечего отменять." : "Bekor qilinadigan narsa yo'q.");
  }
});

// ==== Admin: Okuma / Dinleme testlari ====
function adminExamMenu(ctx, section) {
  const title = EXAM_TITLES[section];
  const key = exams[section];
  let status;
  if (!key) {
    status = "⚠️ Test hali kiritilmagan";
  } else {
    const submitted = examResults.filter(r => r.section === section && r.version === key.version).length;
    let timeLine;
    if (!key.deadline) {
      timeLine = "⏰ Tugash vaqti belgilanmagan";
    } else if (Date.now() < key.deadline) {
      timeLine = `⏰ Tugash vaqti: ${formatTashkent(key.deadline)} — davom etmoqda (${formatRemaining(key.deadline - Date.now())} qoldi)`;
    } else {
      timeLine = `⏰ Tugagan: ${formatTashkent(key.deadline)} — javoblar qabul qilinmaydi`;
    }
    status = `✅ Javoblar kiritilgan: ${key.answers.length} ta\n${timeLine}\nTopshirganlar: ${submitted} ta`;
  }
  ctx.reply(
    `${title}\n\n${status}`,
    Markup.inlineKeyboard([
      [Markup.button.callback("✏️ Yangi test (javoblar + vaqt)", `admin:examkey:${section}`)],
      [
        Markup.button.callback("⏰ Vaqtni o'zgartirish", `admin:examtime:${section}`),
        Markup.button.callback("⏹ Hozir yopish", `admin:examclose:${section}`),
      ],
      [Markup.button.callback("👁 Joriy javoblar", `admin:examview:${section}`)],
      [Markup.button.callback("📋 Natijalar", `admin:examres:${section}`)],
      [Markup.button.callback("⬅️ Orqaga", 'admin:back')],
    ])
  );
}

bot.action('admin:back', (ctx) => {
  if (!isAdmin(ctx.chat.id)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  sendAdminPanel(ctx);
});

bot.action(/^admin:exam:(okuma|dinleme)$/, (ctx) => {
  if (!isAdmin(ctx.chat.id)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  adminExamMenu(ctx, ctx.match[1]);
});

// 1-bosqich: to'g'ri javoblarni kiritish
bot.action(/^admin:examkey:(okuma|dinleme)$/, (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  const section = ctx.match[1];
  adminState[chatId] = { mode: 'setkey', section, step: 'answers' };
  ctx.reply(
    `${EXAM_TITLES[section]}: to'g'ri javoblarni yuboring.\n\n` +
    `${EXAM_QUESTION_COUNT} ta javob kerak (har bir javob — bitta harf, masalan A, B, C, D, E).\n` +
    "Yozish usuli: ketma-ket ABCDE... yoki raqam bilan 1-A 2-B 3-C ...\n\n" +
    "Keyingi qadamda testning tugash vaqtini so'rayman.\n" +
    "Bekor qilish: /cancel" +
    (exams[section]
      ? "\n\n⚠️ Diqqat: yangi test saqlansa, eski testga javob qabul qilish to'xtaydi. Eski test natijalarini avval \"📋 Natijalar\" orqali olib qo'yishni tavsiya qilaman."
      : "")
  );
});

// 2-bosqich: javoblar to'g'ri deb tasdiqlangach — tugash vaqti so'raladi
bot.action('admin:keysave', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  const st = adminState[chatId];
  if (!st || st.mode !== 'setkey' || st.step !== 'confirm') {
    ctx.reply("Sessiya topilmadi. Qaytadan boshlash uchun /admin ni bosing.");
    return;
  }
  st.step = 'deadline';
  ctx.reply(
    "⏰ Test qachongacha davom etadi? Tugash vaqtini kiriting (Toshkent vaqti):\n\n" +
    "• 25.12.2026 18:00\n" +
    "• 18:00 (bugun)\n" +
    "• +120 (120 daqiqadan keyin)\n\n" +
    "Bu vaqtdan keyin bot javob qabul qilmaydi.\n" +
    "Bekor qilish: /cancel"
  );
});

// Mavjud testning tugash vaqtini o'zgartirish
bot.action(/^admin:examtime:(okuma|dinleme)$/, (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  const section = ctx.match[1];
  const key = exams[section];
  if (!key) {
    ctx.reply("Avval test javoblarini kiriting (✏️ Yangi test).");
    return;
  }
  adminState[chatId] = { mode: 'settime', section };
  ctx.reply(
    `${EXAM_TITLES[section]}: yangi tugash vaqtini kiriting (Toshkent vaqti).\n\n` +
    `Hozirgi: ${key.deadline ? formatTashkent(key.deadline) : 'belgilanmagan'}\n\n` +
    "• 25.12.2026 18:00\n• 18:00 (bugun)\n• +120 (120 daqiqadan keyin)\n\n" +
    "Bekor qilish: /cancel"
  );
});

// Testni hoziroq yopish
bot.action(/^admin:examclose:(okuma|dinleme)$/, (ctx) => {
  if (!isAdmin(ctx.chat.id)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  const section = ctx.match[1];
  const key = exams[section];
  if (!key) {
    ctx.reply("Bu bo'lim uchun test topilmadi.");
    return;
  }
  key.deadline = Date.now();
  key.notified = true;
  saveExams();
  ctx.reply(
    `⏹ ${EXAM_TITLES[section]} testi yopildi. Endi javoblar qabul qilinmaydi.`,
    Markup.inlineKeyboard([[Markup.button.callback("📋 Natijalarni olish", `admin:examres:${section}`)]])
  );
});

bot.action(/^admin:examview:(okuma|dinleme)$/, (ctx) => {
  if (!isAdmin(ctx.chat.id)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  const section = ctx.match[1];
  const key = exams[section];
  if (!key) {
    ctx.reply("Bu bo'lim uchun javoblar hali kiritilmagan.");
    return;
  }
  ctx.replyWithHTML(
    `<b>${EXAM_TITLES[section]}</b> — joriy javoblar (${key.answers.length} ta, saqlangan: ${formatTashkent(new Date(key.updatedAt).getTime())}):\n` +
    `<pre>${formatAnswersForDisplay(key.answers)}</pre>`
  );
});

// Natijalar: faqat test vaqti tugagach beriladi — ball bo'yicha tartiblangan Excel fayl
bot.action(/^admin:examres:(okuma|dinleme)$/, async (ctx) => {
  if (!isAdmin(ctx.chat.id)) return ctx.answerCbQuery();
  ctx.answerCbQuery();
  const section = ctx.match[1];
  const title = EXAM_TITLES[section];
  const sectionName = section === 'okuma' ? 'Okuma' : 'Dinleme';
  const key = exams[section];
  if (!key) {
    ctx.reply("Bu bo'lim uchun test hali kiritilmagan.");
    return;
  }
  const submitted = examResults.filter(r => r.section === section && r.version === key.version);

  if (key.deadline && Date.now() < key.deadline) {
    ctx.reply(
      `⏳ ${title} testi hali davom etmoqda.\n\n` +
      `Tugash vaqti: ${formatTashkent(key.deadline)} (${formatRemaining(key.deadline - Date.now())} qoldi)\n` +
      `Hozircha topshirganlar: ${submitted.length} ta\n\n` +
      "Natijalar vaqt tugagach ochiladi. Ertaroq tugatish uchun \"⏹ Hozir yopish\" tugmasidan foydalaning."
    );
    return;
  }
  if (submitted.length === 0) {
    ctx.reply(`${title}: test tugagan, lekin hech kim topshirmagan.`);
    return;
  }

  const rows = buildRankedRows(section, submitted);
  const avg = Math.round((rows.reduce((s, r) => s + r.Ball, 0) / rows.length) * 100) / 100;

  let summary =
    `<b>${title} — natijalar</b>\n` +
    (key.deadline ? `⏰ Tugagan: ${formatTashkent(key.deadline)}\n` : '') +
    `👥 Topshirganlar: ${rows.length} ta\n` +
    `📊 O'rtacha ball: ${avg}\n\n` +
    "🏆 Eng yaxshi 10 ta:\n";
  rows.slice(0, 10).forEach(r => {
    summary += `${r["O'rin"]}. ${escapeHtml(r['Ism familiya'])} — ${r.Ball} ball (to'g'ri: ${r["To'g'ri"]})\n`;
  });
  await ctx.replyWithHTML(summary);

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), 'Natijalar');
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ["Bo'lim", sectionName],
      ['Tugash vaqti', key.deadline ? `${formatTashkent(key.deadline)} (Toshkent)` : 'belgilanmagan'],
      ['Topshirganlar', rows.length],
      ["O'rtacha ball", avg],
      ['Eng yuqori ball', rows[0].Ball],
    ]),
    'Test haqida'
  );
  const resultsBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  await ctx.replyWithDocument(
    { source: resultsBuffer, filename: `${sectionName}-natijalar.xlsx` },
    { caption: `📥 ${title} — to'liq natijalar (ball bo'yicha tartiblangan)` }
  );
});

// O'quvchiga testni qaytadan topshirish imkonini berish: /qayta <chat_id> <okuma|dinleme>
bot.command('qayta', (ctx) => {
  const chatId = ctx.chat.id;
  if (!isAdmin(chatId)) return;
  const parts = ctx.message.text.trim().split(/\s+/);
  const targetId = parseInt(parts[1], 10);
  const section = (parts[2] || '').toLowerCase();
  if (isNaN(targetId) || !EXAM_SECTIONS.includes(section)) {
    ctx.reply("Foydalanish: /qayta <chat_id> <okuma|dinleme>\nMasalan: /qayta 123456789 okuma");
    return;
  }
  const key = exams[section];
  if (!key) {
    ctx.reply("Bu bo'lim uchun test kiritilmagan.");
    return;
  }
  const before = examResults.length;
  examResults = examResults.filter(r => !(r.chatId === targetId && r.section === section && r.version === key.version));
  saveExamResults();
  ctx.reply(
    before === examResults.length
      ? "Bu o'quvchining joriy testda natijasi topilmadi."
      : "✅ Natija o'chirildi. O'quvchi (test vaqti tugamagan bo'lsa) testni qaytadan topshira oladi."
  );
});

// Test vaqti tugaganda adminga o'zi xabar beradi (har 30 soniyada tekshiriladi)
function checkExamDeadlines() {
  EXAM_SECTIONS.forEach(section => {
    const key = exams[section];
    if (!key || !key.deadline || key.notified) return;
    if (Date.now() < key.deadline) return;
    key.notified = true;
    saveExams();
    const count = examResults.filter(r => r.section === section && r.version === key.version).length;
    ADMIN_IDS.forEach(adminId => {
      bot.telegram.sendMessage(
        adminId,
        `⏰ ${EXAM_TITLES[section]} testining vaqti tugadi.\nTopshirganlar: ${count} ta.`,
        Markup.inlineKeyboard([[Markup.button.callback("📋 Natijalarni olish", `admin:examres:${section}`)]])
      ).catch(() => {});
    });
  });
}

// Bu handler ENG OXIRIDA turishi kerak, chunki u barcha matnlarni ushlaydi
bot.on('text', async (ctx) => {
  try {
    await handleTextMessage(ctx);
  } catch (e) {
    console.error("bot.on('text') kutilmagan xato:", e);
    const chatId = ctx.chat.id;
    const lang = getLang(chatId);
    try {
      await ctx.reply(
        lang === 'ru'
          ? 'Извините, произошла техническая ошибка. Попробуйте написать ещё раз.'
          : "Kechirasiz, texnik xatolik yuz berdi. Iltimos, xabaringizni qayta yozib ko'ring."
      );
    } catch (e2) {
      console.error('Xatoni xabar qilishda ham xato:', e2.message);
    }
  }
});

async function handleTextMessage(ctx) {
  const chatId = ctx.chat.id;
  const state = regState[chatId];
  const text = ctx.message.text;
  const tt = t(chatId);

  if (text.startsWith('/')) return; // buyruqlarni bu yerda ishlatmaymiz

  // ==== Admin broadcast rejimida bo'lsa ====
  if (isAdmin(chatId) && adminState[chatId] && adminState[chatId].mode === 'broadcast') {
    delete adminState[chatId];

    const uniqueChatIds = [...new Set(allUsers.map(u => u.chatId))]
      .filter(id => !isAdmin(id)); // adminlarga o'z xabari qaytarilmaydi
    let sent = 0;
    let failed = 0;

    ctx.reply(`⏳ ${uniqueChatIds.length} ta o'quvchiga yuborilmoqda...`);

    for (const targetId of uniqueChatIds) {
      try {
        await ctx.telegram.sendMessage(targetId, text);
        sent++;
      } catch (e) {
        failed++;
      }
      await new Promise(resolve => setTimeout(resolve, 50)); // Telegram limitiga zid bo'lmaslik uchun
    }

    ctx.reply(`✅ Yuborildi: ${sent} ta\n❌ Yetib bormadi: ${failed} ta`);
    return;
  }

  // ==== Admin: yangi test (javoblar + tugash vaqti) kiritayotgan bo'lsa ====
  if (isAdmin(chatId) && adminState[chatId] && adminState[chatId].mode === 'setkey') {
    const st = adminState[chatId];
    const title = EXAM_TITLES[st.section];

    if (st.step === 'confirm') {
      ctx.reply("Iltimos, yuqoridagi tugmalardan birini bosing: \"Davom etish\" yoki \"Qayta kiritish\". Bekor qilish: /cancel");
      return;
    }

    if (st.step === 'deadline') {
      const dl = parseDeadline(text);
      if (!dl.ok) {
        ctx.reply('❌ ' + deadlineErrorText(dl) + '\n\nQaytadan yuboring yoki /cancel bilan bekor qiling.');
        return;
      }
      exams[st.section] = {
        answers: st.answers,
        version: Date.now(),
        updatedAt: new Date().toISOString(),
        deadline: dl.ts,
        notified: false,
      };
      saveExams();
      delete adminState[chatId];
      ctx.reply(
        `✅ ${title} testi saqlandi.\n\n` +
        `📝 Javoblar: ${st.answers.length} ta\n` +
        `⏰ Tugash vaqti: ${formatTashkent(dl.ts)} (Toshkent vaqti)\n\n` +
        `Endi o'quvchilar botdagi "${title}" bo'limiga kirib javob yuborishi mumkin. ` +
        "Vaqt tugagach bot javob qabul qilmaydi, natijalarni admin paneldan (📋 Natijalar) olasiz."
      );
      return;
    }

    // step === 'answers'
    const parsed = parseAnswers(text, EXAM_QUESTION_COUNT, false);
    if (!parsed.ok) {
      ctx.reply('❌ ' + examErrorText('uz', parsed, EXAM_QUESTION_COUNT) + '\n\nQaytadan yuboring yoki /cancel bilan bekor qiling.');
      return;
    }
    st.answers = parsed.answers;
    st.step = 'confirm';
    ctx.replyWithHTML(
      `<b>${title}</b> — kiritilgan javoblar (${parsed.answers.length} ta):\n<pre>${formatAnswersForDisplay(parsed.answers)}</pre>\nTo'g'rimi?`,
      Markup.inlineKeyboard([[
        Markup.button.callback("✅ Davom etish", 'admin:keysave'),
        Markup.button.callback("✏️ Qayta kiritish", `admin:examkey:${st.section}`),
      ]])
    );
    return;
  }

  // ==== Admin: mavjud testning tugash vaqtini o'zgartirayotgan bo'lsa ====
  if (isAdmin(chatId) && adminState[chatId] && adminState[chatId].mode === 'settime') {
    const st = adminState[chatId];
    const key = exams[st.section];
    if (!key) {
      delete adminState[chatId];
      ctx.reply("Bu bo'lim uchun test topilmadi.");
      return;
    }
    const dl = parseDeadline(text);
    if (!dl.ok) {
      ctx.reply('❌ ' + deadlineErrorText(dl) + '\n\nQaytadan yuboring yoki /cancel bilan bekor qiling.');
      return;
    }
    key.deadline = dl.ts;
    key.notified = false;
    saveExams();
    delete adminState[chatId];
    ctx.reply(`✅ ${EXAM_TITLES[st.section]}: yangi tugash vaqti — ${formatTashkent(dl.ts)} (Toshkent vaqti).`);
    return;
  }

  // ==== Ism-familya so'ralayotgan bo'lsa ====
  const ps = profileState[chatId];
  if (ps) {
    const name = text.trim().replace(/\s+/g, ' ');
    if (name.length < 5 || name.length > 60 || name.split(' ').length < 2) {
      ctx.reply(tt.nameTooShort);
      return;
    }
    setProfileName(chatId, name);
    delete profileState[chatId];
    if (ps.next === 'menu') {
      ctx.reply(tt.mainMenuTitle, mainMenuKeyboard(chatId));
    } else {
      openExamSection(ctx, ps.next);
    }
    return;
  }

  // ==== O'quvchi Okuma/Dinleme javoblarini yuborayotgan bo'lsa ====
  let es = examState[chatId];
  if (es && Date.now() - es.startedAt > EXAM_SESSION_MS) {
    delete examState[chatId];
    es = undefined;
  }
  if (es) {
    if (es.step === 'confirm') {
      ctx.reply(
        getLang(chatId) === 'ru'
          ? 'Пожалуйста, нажмите одну из кнопок выше: «Подтвердить» или «Ввести заново».'
          : "Iltimos, yuqoridagi tugmalardan birini bosing: \"Tasdiqlash\" yoki \"Qayta kiritish\"."
      );
      return;
    }
    const key = exams[es.section];
    if (!key || key.version !== es.version) {
      delete examState[chatId];
      ctx.reply(tt.examKeyChanged);
      return;
    }
    if (examIsFinished(key)) {
      delete examState[chatId];
      ctx.replyWithHTML(tt.examClosed(EXAM_TITLES[es.section]));
      return;
    }
    const parsed = parseAnswers(text, key.answers.length, true);
    if (!parsed.ok) {
      ctx.reply(tt.examParseError(examErrorText(getLang(chatId), parsed, key.answers.length)));
      return;
    }
    es.answers = parsed.answers;
    es.step = 'confirm';
    ctx.replyWithHTML(
      tt.examConfirm(EXAM_TITLES[es.section], formatAnswersForDisplay(parsed.answers)),
      Markup.inlineKeyboard([[
        Markup.button.callback(tt.examConfirmBtn, 'exam_confirm'),
        Markup.button.callback(tt.examRedoBtn, 'exam_redo'),
      ]])
    );
    return;
  }

  // Agar ro'yxatdan o'tish jarayonida bo'lmasa — bu erkin savol
  if (!state) {
    if (isAdmin(chatId)) return; // admin o'zi yozsa, bu yerga kirmaydi

    // Til hali tanlanmagan bo'lsa ham (foydalanuvchi /start bosmagan,
    // botdan umuman foydalanmagan bo'lsa ham) — standart o'zbek tilida
    // javob beramiz va uni ro'yxatga olib qo'yamiz.
    const lang = getLang(chatId);
    if (!userLang[chatId]) {
      userLang[chatId] = lang;
      registerUser(chatId, lang);
    }

    if (!botSettings.isOnline) {
      // OFFLINE rejim — AI o'qituvchi nomidan avtomatik javob beradi
      try {
        await ctx.sendChatAction('typing');
        const answer = await askAI(text, lang);
        ctx.reply(answer);
      } catch (e) {
        console.error('AI xatosi:', e.message);
        ctx.reply(
          lang === 'ru'
            ? 'Извините, произошла ошибка. Попробуйте позже или свяжитесь с админом.'
            : "Kechirasiz, xatolik yuz berdi. Keyinroq urinib ko'ring yoki admin bilan bog'laning."
        );
      }
    } else {
      // ONLINE rejim — xabar adminlarga yuboriladi, avtomatik javob berilmaydi
      const senderName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || ctx.from.username || 'Foydalanuvchi';
      const forwardMsg =
        `📩 <b>Yangi xabar</b>\n` +
        `👤 ${senderName} (ID: <code>${chatId}</code>)\n\n` +
        `${text}\n\n` +
        `Javob berish: <code>/reply ${chatId} matn</code>`;

      ADMIN_IDS.forEach(adminId => {
        bot.telegram.sendMessage(adminId, forwardMsg, { parse_mode: 'HTML' }).catch(() => {});
      });

      ctx.reply(
        getLang(chatId) === 'ru'
          ? 'Ваше сообщение передано учителю. Он ответит вам в ближайшее время.'
          : "Xabaringiz o'qituvchiga yetkazildi. Tez orada javob beradi."
      );
    }
    return;
  }

  if (state.step === 'name') {
    state.data.name = text.trim();
    state.step = 'age';
    ctx.reply(tt.askAge);
    return;
  }

  if (state.step === 'age') {
    const age = parseInt(text.trim(), 10);
    if (isNaN(age) || age <= 0 || age > 100) {
      ctx.reply(tt.invalidAge);
      return;
    }
    state.data.age = age;
    state.step = 'phone';
    ctx.reply(
      tt.askPhone,
      Markup.keyboard([[Markup.button.contactRequest(tt.sharePhoneBtn)]]).resize().oneTime()
    );
    return;
  }

  if (state.step === 'phone') {
    state.data.phone = text.trim();
    finishRegistration(ctx, chatId, state);
    return;
  }

  // Kutilmagan holat (masalan: ro'yxatdan o'tishning "tugma bosish" bosqichida matn yozilgan).
  // Jim qolmaymiz — nima qilish kerakligini aytamiz.
  ctx.reply(
    getLang(chatId) === 'ru'
      ? 'Пожалуйста, воспользуйтесь кнопками выше. Чтобы начать заново, нажмите /start.'
      : "Iltimos, yuqoridagi tugmalardan foydalaning. Boshidan boshlash uchun /start ni bosing."
  );
}

// ==== Telefon "Raqamni yuborish" tugmasi orqali kelsa ====
bot.on('contact', (ctx) => {
  const chatId = ctx.chat.id;

  const state = regState[chatId];
  if (!state || state.step !== 'phone') return;

  state.data.phone = ctx.message.contact.phone_number;
  finishRegistration(ctx, chatId, state);
});

function normalizePhone(phone) {
  return (phone || '').replace(/\D/g, ''); // faqat raqamlarni qoldiradi
}

function normalizeName(name) {
  return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function findExistingStudent(name, phone) {
  const normPhone = normalizePhone(phone);
  const normName = normalizeName(name);
  return students.find(
    s => normalizePhone(s.phone) === normPhone || normalizeName(s.name) === normName
  );
}

const alreadyRegisteredText = {
  uz: (s) =>
    "⚠️ <b>Siz allaqachon kursga yozilgansiz!</b>\n\n" +
    `👤 Ism: ${s.name}\n` +
    `📞 Telefon: ${s.phone}\n` +
    `📚 Daraja: ${s.level}\n` +
    `🏫 Shakl: ${s.format === 'online' ? 'Onlayn' : 'Oflayn'}\n\n` +
    "Agar ma'lumotlaringizni o'zgartirish kerak bo'lsa, admin bilan bog'laning.",
  ru: (s) =>
    "⚠️ <b>Вы уже записаны на курс!</b>\n\n" +
    `👤 Имя: ${s.name}\n` +
    `📞 Телефон: ${s.phone}\n` +
    `📚 Уровень: ${s.level}\n` +
    `🏫 Формат: ${s.format === 'online' ? 'Онлайн' : 'Офлайн'}\n\n` +
    "Если нужно изменить данные, свяжитесь с администратором.",
};

function finishRegistration(ctx, chatId, state) {
  const tt = t(chatId);
  const lang = getLang(chatId);

  const existing = findExistingStudent(state.data.name, state.data.phone);
  if (existing) {
    delete regState[chatId];
    const msg = alreadyRegisteredText[lang](existing);
    ctx.replyWithHTML(msg, mainMenuKeyboard(chatId));
    return;
  }

  const student = {
    chatId,
    lang,
    format: state.data.format,
    level: state.data.level,
    name: state.data.name,
    age: state.data.age,
    phone: state.data.phone,
    date: new Date().toISOString(),
  };
  students.push(student);
  saveStudents();
  delete regState[chatId];

  ctx.replyWithHTML(tt.regDone(student), mainMenuKeyboard(chatId));
}

// ==== Kunlik so'z eslatmasi ====
const dailyWords = [
  // Asosiy iboralar
  { tr: "merhaba", uz: "salom", ru: "привет" },
  { tr: "teşekkür ederim", uz: "rahmat", ru: "спасибо" },
  { tr: "günaydın", uz: "xayrli tong", ru: "доброе утро" },
  { tr: "iyi akşamlar", uz: "xayrli kech", ru: "добрый вечер" },
  { tr: "nasılsın", uz: "qandaysiz", ru: "как дела" },
  { tr: "evet", uz: "ha", ru: "да" },
  { tr: "hayır", uz: "yo'q", ru: "нет" },
  { tr: "kitap", uz: "kitob", ru: "книга" },
  { tr: "araba", uz: "mashina", ru: "машина" },
  { tr: "okul", uz: "maktab", ru: "школа" },
  { tr: "dost", uz: "do'st", ru: "друг" },
  { tr: "para", uz: "pul", ru: "деньги" },
  { tr: "öğrenci", uz: "o'quvchi", ru: "ученик" },
  { tr: "sınıf", uz: "sinf", ru: "класс" },
  { tr: "dünya", uz: "dunyo", ru: "мир" },
  { tr: "hayat", uz: "hayot", ru: "жизнь" },
  { tr: "aşk", uz: "sevgi", ru: "любовь" },
  { tr: "iş", uz: "ish", ru: "работа" },
  { tr: "yol", uz: "yo'l", ru: "дорога" },
  { tr: "şehir", uz: "shahar", ru: "город" },

  // Raqamlar 1-20
  { tr: "bir", uz: "bir", ru: "один" },
  { tr: "iki", uz: "ikki", ru: "два" },
  { tr: "üç", uz: "uch", ru: "три" },
  { tr: "dört", uz: "to'rt", ru: "четыре" },
  { tr: "beş", uz: "besh", ru: "пять" },
  { tr: "altı", uz: "olti", ru: "шесть" },
  { tr: "yedi", uz: "yetti", ru: "семь" },
  { tr: "sekiz", uz: "sakkiz", ru: "восемь" },
  { tr: "dokuz", uz: "to'qqiz", ru: "девять" },
  { tr: "on", uz: "o'n", ru: "десять" },
  { tr: "on bir", uz: "o'n bir", ru: "одиннадцать" },
  { tr: "on iki", uz: "o'n ikki", ru: "двенадцать" },
  { tr: "on üç", uz: "o'n uch", ru: "тринадцать" },
  { tr: "on dört", uz: "o'n to'rt", ru: "четырнадцать" },
  { tr: "on beş", uz: "o'n besh", ru: "пятнадцать" },
  { tr: "on altı", uz: "o'n olti", ru: "шестнадцать" },
  { tr: "on yedi", uz: "o'n yetti", ru: "семнадцать" },
  { tr: "on sekiz", uz: "o'n sakkiz", ru: "восемнадцать" },
  { tr: "on dokuz", uz: "o'n to'qqiz", ru: "девятнадцать" },
  { tr: "yirmi", uz: "yigirma", ru: "двадцать" },

  // Hafta kunlari
  { tr: "pazartesi", uz: "dushanba", ru: "понедельник" },
  { tr: "salı", uz: "seshanba", ru: "вторник" },
  { tr: "çarşamba", uz: "chorshanba", ru: "среда" },
  { tr: "perşembe", uz: "payshanba", ru: "четверг" },
  { tr: "cuma", uz: "juma", ru: "пятница" },
  { tr: "cumartesi", uz: "shanba", ru: "суббота" },
  { tr: "pazar", uz: "yakshanba", ru: "воскресенье" },

  // Oylar
  { tr: "ocak", uz: "yanvar", ru: "январь" },
  { tr: "şubat", uz: "fevral", ru: "февраль" },
  { tr: "mart", uz: "mart", ru: "март" },
  { tr: "nisan", uz: "aprel", ru: "апрель" },
  { tr: "mayıs", uz: "may", ru: "май" },
  { tr: "haziran", uz: "iyun", ru: "июнь" },
  { tr: "temmuz", uz: "iyul", ru: "июль" },
  { tr: "ağustos", uz: "avgust", ru: "август" },
  { tr: "eylül", uz: "sentyabr", ru: "сентябрь" },
  { tr: "ekim", uz: "oktyabr", ru: "октябрь" },
  { tr: "kasım", uz: "noyabr", ru: "ноябрь" },
  { tr: "aralık", uz: "dekabr", ru: "декабрь" },

  // Ranglar
  { tr: "kırmızı", uz: "qizil", ru: "красный" },
  { tr: "mavi", uz: "ko'k", ru: "синий" },
  { tr: "yeşil", uz: "yashil", ru: "зелёный" },
  { tr: "sarı", uz: "sariq", ru: "жёлтый" },
  { tr: "siyah", uz: "qora", ru: "чёрный" },
  { tr: "beyaz", uz: "oq", ru: "белый" },
  { tr: "pembe", uz: "pushti", ru: "розовый" },
  { tr: "mor", uz: "binafsha", ru: "фиолетовый" },
  { tr: "turuncu", uz: "to'q sariq", ru: "оранжевый" },
  { tr: "gri", uz: "kulrang", ru: "серый" },
  { tr: "kahverengi", uz: "jigarrang", ru: "коричневый" },

  // Oila
  { tr: "anne", uz: "ona", ru: "мама" },
  { tr: "baba", uz: "ota", ru: "папа" },
  { tr: "kardeş", uz: "aka-uka/opa-singil", ru: "брат/сестра" },
  { tr: "abla", uz: "opa", ru: "старшая сестра" },
  { tr: "ağabey", uz: "aka", ru: "старший брат" },
  { tr: "teyze", uz: "xola", ru: "тётя (по маме)" },
  { tr: "hala", uz: "amma", ru: "тётя (по папе)" },
  { tr: "dayı", uz: "tog'a", ru: "дядя (по маме)" },
  { tr: "amca", uz: "amaki", ru: "дядя (по папе)" },
  { tr: "dede", uz: "bobo", ru: "дедушка" },
  { tr: "büyükanne", uz: "buvi", ru: "бабушка" },
  { tr: "çocuk", uz: "bola", ru: "ребёнок" },
  { tr: "oğul", uz: "o'g'il", ru: "сын" },
  { tr: "kız", uz: "qiz", ru: "дочь / девочка" },
  { tr: "eş", uz: "turmush o'rtoq", ru: "супруг(а)" },

  // Tana a'zolari
  { tr: "baş", uz: "bosh", ru: "голова" },
  { tr: "göz", uz: "ko'z", ru: "глаз" },
  { tr: "kulak", uz: "quloq", ru: "ухо" },
  { tr: "burun", uz: "burun", ru: "нос" },
  { tr: "ağız", uz: "og'iz", ru: "рот" },
  { tr: "diş", uz: "tish", ru: "зуб" },
  { tr: "el", uz: "qo'l", ru: "рука" },
  { tr: "ayak", uz: "oyoq", ru: "нога" },
  { tr: "saç", uz: "soch", ru: "волосы" },
  { tr: "yüz", uz: "yuz", ru: "лицо" },
  { tr: "boyun", uz: "bo'yin", ru: "шея" },
  { tr: "sırt", uz: "orqa", ru: "спина" },
  { tr: "karın", uz: "qorin", ru: "живот" },

  // Ovqat
  { tr: "ekmek", uz: "non", ru: "хлеб" },
  { tr: "su", uz: "suv", ru: "вода" },
  { tr: "süt", uz: "sut", ru: "молоко" },
  { tr: "et", uz: "go'sht", ru: "мясо" },
  { tr: "tavuk", uz: "tovuq", ru: "курица" },
  { tr: "balık", uz: "baliq", ru: "рыба" },
  { tr: "pirinç", uz: "guruch", ru: "рис" },
  { tr: "sebze", uz: "sabzavot", ru: "овощи" },
  { tr: "meyve", uz: "meva", ru: "фрукты" },
  { tr: "elma", uz: "olma", ru: "яблоко" },
  { tr: "muz", uz: "banan", ru: "банан" },
  { tr: "portakal", uz: "apelsin", ru: "апельсин" },
  { tr: "üzüm", uz: "uzum", ru: "виноград" },
  { tr: "domates", uz: "pomidor", ru: "помидор" },
  { tr: "patates", uz: "kartoshka", ru: "картофель" },
  { tr: "soğan", uz: "piyoz", ru: "лук" },
  { tr: "sarımsak", uz: "sarimsoq", ru: "чеснок" },
  { tr: "peynir", uz: "pishloq", ru: "сыр" },
  { tr: "yumurta", uz: "tuxum", ru: "яйцо" },
  { tr: "şeker", uz: "shakar", ru: "сахар" },
  { tr: "tuz", uz: "tuz", ru: "соль" },
  { tr: "çay", uz: "choy", ru: "чай" },
  { tr: "kahve", uz: "qahva", ru: "кофе" },
  { tr: "bal", uz: "asal", ru: "мёд" },

  // Hayvonlar
  { tr: "kedi", uz: "mushuk", ru: "кошка" },
  { tr: "köpek", uz: "it", ru: "собака" },
  { tr: "kuş", uz: "qush", ru: "птица" },
  { tr: "at", uz: "ot", ru: "лошадь" },
  { tr: "inek", uz: "sigir", ru: "корова" },
  { tr: "koyun", uz: "qo'y", ru: "овца" },
  { tr: "tavşan", uz: "quyon", ru: "кролик" },
  { tr: "aslan", uz: "sher", ru: "лев" },
  { tr: "kaplan", uz: "yo'lbars", ru: "тигр" },
  { tr: "fil", uz: "fil", ru: "слон" },
  { tr: "ayı", uz: "ayiq", ru: "медведь" },
  { tr: "kurt", uz: "bo'ri", ru: "волк" },
  { tr: "tilki", uz: "tulki", ru: "лиса" },
  { tr: "yılan", uz: "ilon", ru: "змея" },
  { tr: "kaplumbağa", uz: "toshbaqa", ru: "черепаха" },
  { tr: "arı", uz: "ari", ru: "пчела" },
  { tr: "kelebek", uz: "kapalak", ru: "бабочка" },

  // Uy
  { tr: "ev", uz: "uy", ru: "дом" },
  { tr: "oda", uz: "xona", ru: "комната" },
  { tr: "mutfak", uz: "oshxona", ru: "кухня" },
  { tr: "banyo", uz: "hammom", ru: "ванная" },
  { tr: "kapı", uz: "eshik", ru: "дверь" },
  { tr: "pencere", uz: "deraza", ru: "окно" },
  { tr: "masa", uz: "stol", ru: "стол" },
  { tr: "sandalye", uz: "stul", ru: "стул" },
  { tr: "yatak", uz: "karavot", ru: "кровать" },
  { tr: "dolap", uz: "shkaf", ru: "шкаф" },
  { tr: "televizyon", uz: "televizor", ru: "телевизор" },
  { tr: "buzdolabı", uz: "muzlatgich", ru: "холодильник" },
  { tr: "lamba", uz: "lampa", ru: "лампа" },

  // Kiyim
  { tr: "gömlek", uz: "ko'ylak", ru: "рубашка" },
  { tr: "pantolon", uz: "shim", ru: "брюки" },
  { tr: "etek", uz: "yubka", ru: "юбка" },
  { tr: "ayakkabı", uz: "poyabzal", ru: "обувь" },
  { tr: "çorap", uz: "paypoq", ru: "носки" },
  { tr: "şapka", uz: "shlyapa", ru: "шапка" },
  { tr: "çanta", uz: "sumka", ru: "сумка" },
  { tr: "ceket", uz: "kurtka", ru: "куртка" },
  { tr: "elbise", uz: "libos", ru: "платье" },

  // Kasblar
  { tr: "öğretmen", uz: "o'qituvchi", ru: "учитель" },
  { tr: "doktor", uz: "shifokor", ru: "врач" },
  { tr: "mühendis", uz: "muhandis", ru: "инженер" },
  { tr: "avukat", uz: "advokat", ru: "адвокат" },
  { tr: "polis", uz: "politsiyachi", ru: "полицейский" },
  { tr: "aşçı", uz: "oshpaz", ru: "повар" },
  { tr: "şoför", uz: "haydovchi", ru: "водитель" },
  { tr: "çiftçi", uz: "dehqon", ru: "фермер" },
  { tr: "yazar", uz: "yozuvchi", ru: "писатель" },
  { tr: "ressam", uz: "rassom", ru: "художник" },
  { tr: "hemşire", uz: "hamshira", ru: "медсестра" },
  { tr: "mimar", uz: "me'mor", ru: "архитектор" },

  // Tabiat
  { tr: "güneş", uz: "quyosh", ru: "солнце" },
  { tr: "ay", uz: "oy", ru: "луна" },
  { tr: "yıldız", uz: "yulduz", ru: "звезда" },
  { tr: "gökyüzü", uz: "osmon", ru: "небо" },
  { tr: "deniz", uz: "dengiz", ru: "море" },
  { tr: "dağ", uz: "tog'", ru: "гора" },
  { tr: "orman", uz: "o'rmon", ru: "лес" },
  { tr: "nehir", uz: "daryo", ru: "река" },
  { tr: "göl", uz: "ko'l", ru: "озеро" },
  { tr: "çiçek", uz: "gul", ru: "цветок" },
  { tr: "ağaç", uz: "daraxt", ru: "дерево" },
  { tr: "yağmur", uz: "yomg'ir", ru: "дождь" },
  { tr: "kar", uz: "qor", ru: "снег" },
  { tr: "rüzgar", uz: "shamol", ru: "ветер" },
  { tr: "bulut", uz: "bulut", ru: "облако" },

  // Vaqt
  { tr: "gün", uz: "kun", ru: "день" },
  { tr: "hafta", uz: "hafta", ru: "неделя" },
  { tr: "ay (zaman)", uz: "oy", ru: "месяц" },
  { tr: "bugün", uz: "bugun", ru: "сегодня" },
  { tr: "yarın", uz: "ertaga", ru: "завтра" },
  { tr: "dün", uz: "kecha", ru: "вчера" },
  { tr: "şimdi", uz: "hozir", ru: "сейчас" },
  { tr: "sonra", uz: "keyin", ru: "потом" },
  { tr: "saat", uz: "soat", ru: "час" },
  { tr: "dakika", uz: "daqiqa", ru: "минута" },
  { tr: "zaman", uz: "vaqt", ru: "время" },

  // Hissiyotlar
  { tr: "mutlu", uz: "baxtli", ru: "счастливый" },
  { tr: "üzgün", uz: "xafa", ru: "грустный" },
  { tr: "kızgın", uz: "g'azablangan", ru: "злой" },
  { tr: "yorgun", uz: "charchagan", ru: "уставший" },
  { tr: "heyecanlı", uz: "hayajonlangan", ru: "взволнованный" },
  { tr: "korkmuş", uz: "qo'rqqan", ru: "испуганный" },
  { tr: "sevinçli", uz: "quvonchli", ru: "радостный" },

  // Fe'llar
  { tr: "gitmek", uz: "bormoq", ru: "идти" },
  { tr: "gelmek", uz: "kelmoq", ru: "приходить" },
  { tr: "yemek", uz: "yemoq", ru: "есть" },
  { tr: "içmek", uz: "ichmoq", ru: "пить" },
  { tr: "uyumak", uz: "uxlamoq", ru: "спать" },
  { tr: "okumak", uz: "o'qimoq", ru: "читать" },
  { tr: "yazmak", uz: "yozmoq", ru: "писать" },
  { tr: "konuşmak", uz: "gaplashmoq", ru: "говорить" },
  { tr: "dinlemek", uz: "tinglamoq", ru: "слушать" },
  { tr: "görmek", uz: "ko'rmoq", ru: "видеть" },
  { tr: "duymak", uz: "eshitmoq", ru: "слышать" },
  { tr: "bilmek", uz: "bilmoq", ru: "знать" },
  { tr: "istemek", uz: "xohlamoq", ru: "хотеть" },
  { tr: "sevmek", uz: "sevmoq", ru: "любить" },
  { tr: "çalışmak", uz: "ishlamoq", ru: "работать" },
  { tr: "oynamak", uz: "o'ynamoq", ru: "играть" },
  { tr: "koşmak", uz: "yugurmoq", ru: "бегать" },
  { tr: "yürümek", uz: "yurmoq", ru: "ходить" },
  { tr: "oturmak", uz: "o'tirmoq", ru: "сидеть" },
  { tr: "durmak", uz: "to'xtamoq", ru: "останавливаться" },

  // Sifatlar
  { tr: "büyük", uz: "katta", ru: "большой" },
  { tr: "küçük", uz: "kichik", ru: "маленький" },
  { tr: "güzel", uz: "chiroyli", ru: "красивый" },
  { tr: "çirkin", uz: "xunuk", ru: "некрасивый" },
  { tr: "uzun", uz: "uzun", ru: "длинный" },
  { tr: "kısa", uz: "qisqa", ru: "короткий" },
  { tr: "yeni", uz: "yangi", ru: "новый" },
  { tr: "eski", uz: "eski", ru: "старый" },
  { tr: "sıcak", uz: "issiq", ru: "горячий" },
  { tr: "soğuk", uz: "sovuq", ru: "холодный" },
  { tr: "hızlı", uz: "tez", ru: "быстрый" },
  { tr: "yavaş", uz: "sekin", ru: "медленный" },
  { tr: "kolay", uz: "oson", ru: "лёгкий" },
  { tr: "zor", uz: "qiyin", ru: "трудный" },
  { tr: "ucuz", uz: "arzon", ru: "дешёвый" },
  { tr: "pahalı", uz: "qimmat", ru: "дорогой" },
  { tr: "temiz", uz: "toza", ru: "чистый" },
  { tr: "kirli", uz: "iflos", ru: "грязный" },

  // Savol so'zlari
  { tr: "ne", uz: "nima", ru: "что" },
  { tr: "kim", uz: "kim", ru: "кто" },
  { tr: "nerede", uz: "qayerda", ru: "где" },
  { tr: "ne zaman", uz: "qachon", ru: "когда" },
  { tr: "nasıl", uz: "qanday", ru: "как" },
  { tr: "neden", uz: "nega", ru: "почему" },
  { tr: "kaç", uz: "qancha", ru: "сколько" },
  { tr: "hangi", uz: "qaysi", ru: "какой" },
];

async function sendDailyWords() {
  // 20 tadan so'zlar ro'yxatidan tasodifiy 10 tasini olamiz
  const shuffled = [...dailyWords].sort(() => 0.5 - Math.random());
  const selected = shuffled.slice(0, 10);

  for (const u of allUsers) {
    const lang = u.lang || 'uz';
    const title = lang === 'ru' ? '📩 <b>10 слов дня</b>\n' : "📩 <b>Kunning 10 ta so'zi</b>\n";
    const lines = selected
      .map((w, i) => `${i + 1}. ${w.tr} — ${lang === 'ru' ? w.ru : w.uz}`)
      .join('\n');
    const msg = `${title}\n${lines}`;

    try {
      await bot.telegram.sendMessage(u.chatId, msg, { parse_mode: 'HTML' });
    } catch (e) {
      // Foydalanuvchi botni bloklagan bo'lishi mumkin — o'tkazib yuboramiz
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

// ==== Global xatolarni ushlash — bot hech qachon "jim qolib" ishlamay
// qolmasligi uchun oxirgi xavfsizlik chizig'i ====
bot.catch((err, ctx) => {
  console.error('Global bot xatosi:', err);
  try {
    ctx.reply("Kechirasiz, texnik xatolik yuz berdi. Iltimos, qayta urinib ko'ring.");
  } catch (e) {}
});

// NO_LAUNCH faqat sinovlar uchun (oddiy ishlashda o'rnatilmaydi)
if (!process.env.NO_LAUNCH) {
  // Har kuni 09:00, 13:00 va 21:00 da (Toshkent vaqti bilan)
  ['0 9 * * *', '0 13 * * *', '0 21 * * *'].forEach(cronTime => {
    cron.schedule(cronTime, () => {
      sendDailyWords();
    }, { timezone: 'Asia/Tashkent' });
  });

  // Test vaqti tugaganini tekshirib turadi va adminga xabar beradi
  setInterval(checkExamDeadlines, 30 * 1000);

  bot.launch();
  console.log("Bot ishga tushdi...");
}

// Sinovlar uchun
module.exports = {
  bot,
  parseAnswers,
  gradeAnswers,
  formatAnswersForDisplay,
  parseDeadline,
  formatTashkent,
  examScore,
  buildRankedRows,
  visibleExamResults,
  examIsFinished,
  checkExamDeadlines,
  __state: () => ({ students, exams, examResults, examState, adminState, regState }),
};