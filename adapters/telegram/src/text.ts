import type { Occasion, ProxyTrait, RecommendationReason, SongProblem } from "@harmora/core";

export type Lang = "en" | "fa";

const en = {
  welcome:
    "Hi! I suggest music you might like.\n\nSend me some artists you love, separated by commas.\nExample: Googoosh, Ebi, Coldplay",
  help: "Everything is in /menu: suggestions, moods, taste games, your music and settings.\n\nYou can also send artist names at any time to add favorites, or paste a song link or forward a song to start from it. Rate songs 1-5 so I learn your taste.\n\nSend /translate and a line of lyrics to read it in Latin letters and in English.",
  saved: "Saved ✅",
  suggestButton: "🎵 Suggest songs",
  calibrateButton: "🎯 Quick taste check (5 songs)",
  calibrateHint: "Do you like it?",
  battleButton: "⚔️ This or that",
  blindButton: "🙈 Blind rating",
  quizButton: "🎲 Guess the song",
  whichSong: "Which song is playing?",
  streak: "Streak",
  best: "Best",
  right: "✅ Correct!",
  wrong: "❌ Not quite. It was:",
  playClip: "▶️ Play",
  playAgain: "🔄 Play again",
  quizStopped: "Game over.",
  quizOver: "That game is over. Start a new one from /menu.",
  knowIt: "✔️ Know it",
  knownOn: "✅ Known",
  knownNoted: "I won't suggest it again.",
  knownCleared: "Mark removed.",
  moreLike: "➕ More like this",
  deepDive: "🎤 Deep-dive this artist",
  versions: "🎭 Other versions",
  versionsTitle: "Other versions of",
  versionsCovers: "Covers",
  versionsSameTitle: "Same title, may or may not be a cover",
  versionsNone: "I couldn't find another version of this song.",
  versionsFailed: "I couldn't look that up just now. Try again in a little while.",
  artistUsage: "Send /artist and a name, like /artist Googoosh, for their best-known songs first and the deep cuts after.",
  rediscoverButton: "🔁 Rediscover",
  rediscoverHint: "From your liked songs. Still a favorite?",
  rediscoverNone: "Rate a few songs 4 or 5 first, then I can bring them back.",
  lyrics: "📝 Lyrics",
  lyricsHere: "🔤 Lyrics here",
  lyricsNone: "I couldn't find the lyrics for this song.",
  lyricsFailed: "I couldn't look up the lyrics just now. Try again in a little while.",
  lyricsInstrumental: "This one is instrumental.",
  lyricsRoman: "Sing along (rough spelling in Latin letters)",
  translateGoogle: "🌐 Translate in Google",
  translateOpen: "Open it in Google Translate:",
  translateUsage: "Send /translate and a line, like /translate دلم برات تنگ شده, and I'll write it in Latin letters and open it in Google Translate.",
  friends: "🤝 Friends",
  friendsNone: "No friends here yet. Send someone your invite link to compare taste.",
  friendsHome: "Your friends. Blend makes a deck from both of your artists. 🎁 sends a friend a deck as a present.",
  invite: "✉️ Invite a friend",
  inviteText: "Send this link to a friend. It works for 7 days:",
  inviteGone: "That invite no longer works. Ask for a new link.",
  inviteSelf: "That's your own link. Send it to a friend.",
  inviteAsk: "{name} wants to compare music taste with you. If you agree, you both see a match score, the artists and styles you share, and can make mixed decks from both your artists. Either of you can stop it under Friends.",
  agree: "✅ Share",
  decline: "No thanks",
  declined: "Nothing was shared.",
  blendWith: "Blend with",
  giftFrom: "🎁 {name} sent you a gift deck.",
  giftChoose: "What should {name}'s gift be made from?",
  giftMine: "🙋 My taste",
  giftFromMine: "🎁 {name} sent you a gift deck from their own taste.",
  giftTheirs: "🎧 Their taste",
  giftMixed: "🤝 Both our tastes",
  giftFromMixed: "🎁 {name} sent you a gift deck from both your tastes.",
  giftOpen: "🎁 Open the gift",
  giftSent: "🎁 Gift sent to {name}.",
  giftToday: "You already sent {name} a gift today. Try again tomorrow.",
  giftFailed: "I couldn't reach {name}.",
  stopSharing: "✖️ Stop",
  stopped: "Stopped sharing.",
  friendsFull: "One of you has the most friends allowed. Remove one first.",
  matchTitle: "You and {name}: {score}% match",
  matchUnknown: "You're connected with {name}. There's no match score until you both like a few artists.",
  sharedArtists: "Shared artists:",
  sharedStyles: "Shared styles:",
  addToList: "📁 Add to list",
  guess: "🔮 My guess:",
  guessOn: "you gave",
  guessExact: "spot on",
  guessOff: "off by",
  guessStats: "Guesses within a star:",
  guiltyOn: "🙈 Guilty pleasure",
  guiltyOff: "🙈 Guilty pleasure ✓",
  guiltyNoted: "Kept, but it won't shape your taste.",
  guiltyCleared: "Counts towards your taste again.",
  mystery: "Mystery song",
  blindHint: "Play it and rate it to see who it is.",
  alreadyRated: "Already rated.",
  thisOrThat: "Which would you rather hear?",
  neither: "🤷 Neither",
  stop: "Stop",
  champion: "🏆 Your champion:",
  noChampion: "No champion this time.",
  preview: "▶️ Preview",
  wrappedNone: "Rate at least 5 songs in the last 30 days and I can draw your month.",
  wrappedCaption: "My month in music, by @HarmoraBot",
  tooFast: "That's a lot of lookups at once. Try again in a minute.",
  crowded: "Lots of people are asking for songs right now. Try again in a moment.",
  slowDown: "One preview at a time, please. Try again in a moment.",
  noPreview: "No preview available for that song right now.",
  battleOver: "That match is over. Start a new one from /menu.",
  calibrated: "Thanks, now I know you better.",
  didYouMean: "Did you mean one of these instead of",
  keepTyped: "Keep as typed",
  nameFixed: "Saved as",
  seeded: "Seeded with",
  seedFailed: "I couldn't read that song link. Send artist names, or a YouTube, Spotify or Deezer track link.",
  importUsage: "Usage: /import <ListenBrainz username> - brings in your top artists",
  imported: "Imported artists:",
  importFailed: "No public ListenBrainz artists found for that username.",
  back: "‹ Back",
  next: "Next ›",
  more: "🔄 More songs",
  searching: "Looking for songs…",
  busy: "Still working on your songs. Please wait a moment.",
  nothing: "I couldn't find anything new. Add more artists or try another mood.",
  trouble: "Some music sources are not answering, so results may be limited.",
  needArtists: "First tell me some artists you love, separated by commas.",
  avoidUsage: "Usage: /avoid <artist>",
  avoided: "OK, I won't suggest that artist.",
  countryUsage: "Usage: /country <two-letter code>, e.g. /country IR",
  countrySaved: "Country saved.",
  deleted: "All your data has been erased. Send /start to begin again.",
  rated: "Thanks!",
  expired: "I no longer know that song. Open /menu for new ones.",
  error: "Something went wrong. Please try again.",
  listen: "▶️ YouTube",
  yes: "Yes, fewer of those",
  no: "No, that's not it",
  other: "Something else",
  lowSongs: "You rated these new songs low:",
  lowSong: "You rated this new song low",
  whatWrong: "What was wrong?",
  skip: "Skip",
  singer: "The singer",
  style: "The style",
  language: "The language",
  song: "Just this song",
  complaintSaved: "Thanks, I'll take that into account.",
  askNote: "Tell me what's wrong in one message. Open /menu to skip.",
  noteSaved: "Thanks, noted.",
};

const fa: typeof en = {
  welcome:
    "سلام! من آهنگ‌هایی پیشنهاد می‌کنم که شاید دوست داشته باشی.\n\nچند خواننده‌ی محبوبت را با ویرگول بنویس.\nمثال: گوگوش، ابی، داریوش",
  help: "همه چیز در /menu است: پیشنهاد آهنگ، حال‌وهوا، بازی‌های سلیقه، موسیقی تو و تنظیمات.\n\nهر وقت خواستی اسم خواننده بفرست، لینک آهنگ بچسبان یا آهنگی فوروارد کن. با امتیاز ۱ تا ۵ سلیقه‌ات را یاد می‌گیرم.\n\n/translate و یک خط از متن آهنگ بفرست تا با حروف لاتین و ترجمه‌اش را ببینی.",
  saved: "ذخیره شد ✅",
  suggestButton: "🎵 آهنگ پیشنهاد بده",
  calibrateButton: "🎯 سنجش سریع سلیقه (۵ آهنگ)",
  calibrateHint: "دوستش داری؟",
  battleButton: "⚔️ این یا آن",
  blindButton: "🙈 امتیاز ناشناس",
  quizButton: "🎲 حدس بزن کدام آهنگ",
  whichSong: "کدام آهنگ پخش می‌شود؟",
  streak: "پشت سر هم",
  best: "رکورد",
  right: "✅ درست بود!",
  wrong: "❌ نه. این بود:",
  playClip: "▶️ پخش",
  playAgain: "🔄 دوباره بازی",
  quizStopped: "بازی تمام شد.",
  quizOver: "این بازی تمام شده. بازی تازه را از /menu شروع کن.",
  knowIt: "✔️ می‌شناسمش",
  knownOn: "✅ می‌شناسم",
  knownNoted: "دیگر پیشنهادش نمی‌کنم.",
  knownCleared: "نشان برداشته شد.",
  moreLike: "➕ شبیه این بیشتر",
  deepDive: "🎤 گشت در آثار این خواننده",
  versions: "🎭 اجراهای دیگر",
  versionsTitle: "اجراهای دیگر",
  versionsCovers: "بازخوانی‌ها",
  versionsSameTitle: "هم‌نام؛ شاید بازخوانی نباشد",
  versionsNone: "اجرای دیگری از این آهنگ پیدا نکردم.",
  versionsFailed: "الان نتوانستم جست‌وجو کنم. کمی بعد دوباره امتحان کن.",
  artistUsage: "/artist و یک نام بفرست، مثل /artist گوگوش، تا اول معروف‌ترین آهنگ‌هایش و بعد آهنگ‌های کمتر شنیده‌شده را ببینی.",
  rediscoverButton: "🔁 دوباره‌شنیدن",
  rediscoverHint: "از آهنگ‌های محبوبت. هنوز دوستش داری؟",
  rediscoverNone: "اول چند آهنگ را ۴ یا ۵ امتیاز بده تا بتوانم برگردانمشان.",
  lyrics: "📝 متن آهنگ",
  lyricsHere: "🔤 متن همین‌جا",
  lyricsNone: "متن این آهنگ را پیدا نکردم.",
  lyricsFailed: "الان نتوانستم متن را پیدا کنم. کمی بعد دوباره امتحان کن.",
  lyricsInstrumental: "این آهنگ کلام ندارد.",
  lyricsRoman: "برای همخوانی (نوشتن تقریبی با حروف لاتین)",
  translateGoogle: "🌐 ترجمه در گوگل",
  translateOpen: "آن را در Google Translate باز کن:",
  translateUsage: "/translate و یک خط بفرست، مثل /translate دلم برات تنگ شده، تا با حروف لاتین بنویسمش و ترجمه‌اش کنم.",
  friends: "🤝 دوستان",
  friendsNone: "هنوز دوستی اینجا نیست. لینک دعوتت را برای کسی بفرست تا سلیقه‌ها را مقایسه کنید.",
  friendsHome: "دوستانت. «ترکیب» دسته‌ای از خواننده‌های هر دوی شما می‌سازد. 🎁 برای دوستت یک دسته آهنگ هدیه می‌فرستد.",
  invite: "✉️ دعوت دوست",
  inviteText: "این لینک را برای دوستت بفرست. تا ۷ روز کار می‌کند:",
  inviteGone: "این دعوت دیگر کار نمی‌کند. لینک تازه بخواه.",
  inviteSelf: "این لینک خودت است. برای دوستت بفرست.",
  inviteAsk: "{name} می‌خواهد سلیقه‌ی موسیقی‌تان را مقایسه کند. اگر قبول کنی، هر دو درصد هماهنگی و خواننده‌ها و سبک‌های مشترک را می‌بینید و می‌توانید دسته‌ی ترکیبی از خواننده‌های هر دو بسازید. هر کدام می‌توانید از بخش دوستان آن را قطع کنید.",
  agree: "✅ قبول",
  decline: "نه، ممنون",
  declined: "چیزی به اشتراک گذاشته نشد.",
  blendWith: "ترکیب با",
  giftFrom: "🎁 {name} برایت یک دسته آهنگ هدیه فرستاد.",
  giftChoose: "هدیه برای {name} از چه ساخته شود؟",
  giftMine: "🙋 سلیقهٔ من",
  giftFromMine: "🎁 {name} برایت دسته‌ای از سلیقهٔ خودش هدیه فرستاد.",
  giftTheirs: "🎧 سلیقهٔ خودش",
  giftMixed: "🤝 سلیقهٔ هر دو",
  giftFromMixed: "🎁 {name} برایت دسته‌ای از سلیقهٔ هر دوی شما هدیه فرستاد.",
  giftOpen: "🎁 باز کردن هدیه",
  giftSent: "🎁 هدیه برای {name} فرستاده شد.",
  giftToday: "امروز برای {name} هدیه فرستاده‌ای. فردا دوباره امتحان کن.",
  giftFailed: "نشد به {name} برسانم.",
  stopSharing: "✖️ قطع",
  stopped: "اشتراک قطع شد.",
  friendsFull: "یکی از شما به بیشترین تعداد دوست رسیده. اول یکی را حذف کنید.",
  matchTitle: "تو و {name}: {score}٪ هماهنگی",
  matchUnknown: "با {name} وصل شدی. تا هر دو چند خواننده را نپسندید، درصدی در کار نیست.",
  sharedArtists: "خواننده‌های مشترک:",
  sharedStyles: "سبک‌های مشترک:",
  addToList: "📁 افزودن به فهرست",
  guess: "🔮 حدس من:",
  guessOn: "تو دادی",
  guessExact: "دقیق",
  guessOff: "اختلاف",
  guessStats: "حدس‌های نزدیک (حداکثر یک ستاره):",
  guiltyOn: "🙈 لذت پنهان",
  guiltyOff: "🙈 لذت پنهان ✓",
  guiltyNoted: "نگه داشته شد، ولی روی سلیقه‌ات اثر نمی‌گذارد.",
  guiltyCleared: "دوباره روی سلیقه‌ات اثر می‌گذارد.",
  mystery: "آهنگ ناشناس",
  blindHint: "گوش کن و امتیاز بده تا ببینی کیست.",
  alreadyRated: "قبلاً امتیاز داده‌ای.",
  thisOrThat: "کدام را ترجیح می‌دهی؟",
  neither: "🤷 هیچ‌کدام",
  stop: "بس است",
  champion: "🏆 قهرمان تو:",
  noChampion: "این بار قهرمانی در کار نیست.",
  preview: "▶️ پیش‌نمایش",
  wrappedNone: "در ۳۰ روز گذشته دست‌کم به ۵ آهنگ امتیاز بده تا ماهت را تصویر کنم.",
  wrappedCaption: "ماه من با موسیقی، از @HarmoraBot",
  tooFast: "خیلی سریع درخواست دادی. یک دقیقه دیگر دوباره امتحان کن.",
  crowded: "الان خیلی‌ها آهنگ می‌خواهند. کمی بعد دوباره امتحان کن.",
  slowDown: "هر بار فقط یک پیش‌نمایش. کمی بعد دوباره امتحان کن.",
  noPreview: "فعلاً پیش‌نمایشی برای این آهنگ در دسترس نیست.",
  battleOver: "این دور تمام شده. دور جدید را از /menu شروع کن.",
  calibrated: "ممنون، حالا بهتر می‌شناسمت.",
  didYouMean: "منظورت یکی از این‌ها بود به‌جای",
  keepTyped: "همان که نوشتم",
  nameFixed: "ذخیره شد:",
  seeded: "با این آهنگ شروع می‌کنم:",
  seedFailed: "این لینک آهنگ را نتوانستم بخوانم. اسم خواننده بفرست، یا لینک آهنگ یوتیوب، اسپاتیفای یا دیزر.",
  importUsage: "روش استفاده: /import <نام کاربری ListenBrainz> - خواننده‌های محبوبت را می‌آورد",
  imported: "خواننده‌های واردشده:",
  importFailed: "برای این نام کاربری، خواننده‌ی عمومی در ListenBrainz پیدا نشد.",
  back: "قبلی",
  next: "بعدی",
  more: "🔄 آهنگ‌های بیشتر",
  searching: "دارم دنبال آهنگ می‌گردم…",
  busy: "هنوز دارم آهنگ پیدا می‌کنم. کمی صبر کن.",
  nothing: "چیز تازه‌ای پیدا نکردم. خواننده‌های بیشتری اضافه کن.",
  trouble: "بعضی منابع موسیقی جواب نمی‌دهند، شاید نتیجه‌ها کم باشد.",
  needArtists: "اول چند خواننده‌ی محبوبت را با ویرگول بنویس.",
  avoidUsage: "روش استفاده: /avoid <خواننده>",
  avoided: "باشه، دیگر پیشنهادش نمی‌دهم.",
  countryUsage: "روش استفاده: /country <کد دوحرفی>، مثل /country IR",
  countrySaved: "کشور ذخیره شد.",
  deleted: "همه‌ی اطلاعاتت پاک شد. برای شروع دوباره /start را بفرست.",
  rated: "ممنون!",
  expired: "این آهنگ را دیگر ندارم. از /menu دوباره بگیر.",
  error: "مشکلی پیش آمد. دوباره تلاش کن.",
  listen: "▶️ یوتیوب",
  yes: "بله، کمتر باشد",
  no: "نه، مشکل این نیست",
  other: "چیز دیگر",
  lowSongs: "به این آهنگ‌های جدید امتیاز کم دادی:",
  lowSong: "به این آهنگ جدید امتیاز کم دادی",
  whatWrong: "مشکل چه بود؟",
  skip: "رد کردن",
  singer: "خواننده",
  style: "سبک",
  language: "زبان",
  song: "فقط همین آهنگ",
  complaintSaved: "ممنون، در نظر می‌گیرم.",
  askNote: "در یک پیام بنویس مشکل چیست. برای رد کردن /menu را باز کن.",
  noteSaved: "ممنون، یادداشت شد.",
};

export const OCCASION_NAMES: Readonly<Record<Lang, Record<Occasion, string>>> = {
  en: { yalda: "🍉 Yalda night", nowruz: "🌱 Nowruz", ramadan: "🌙 Ramadan evenings", rain: "🌧 Rainy day" },
  fa: { yalda: "🍉 شب یلدا", nowruz: "🌱 نوروز", ramadan: "🌙 شب‌های رمضان", rain: "🌧 روز بارانی" },
};

export const TEXT: Readonly<Record<Lang, typeof en>> = { en, fa };

/** The yes/no question about what the low-rated new artists have in common. */
export function askAbout(trait: ProxyTrait, lang: Lang): string {
  const isFa = lang === "fa";
  let what: string;
  if (trait.kind === "script") {
    what =
      trait.value === "persian"
        ? isFa ? "آهنگ‌های فارسی" : "Persian-script songs"
        : isFa ? "آهنگ‌های غیرفارسی" : "Latin-script songs";
  } else if (trait.kind === "country") {
    const name = new Intl.DisplayNames([lang], { type: "region" }).of(trait.value) ?? trait.value;
    what = isFa ? `خواننده‌هایی از ${name}` : `artists from ${name}`;
  } else {
    what = isFa ? `سبک «${trait.value}»` : `“${trait.value}” songs`;
  }
  return isFa
    ? `بیشترشان ${what} هستند. از این‌ها کمتر پیشنهاد بدهم؟`
    : `Most of them are ${what}. Should I suggest fewer of those?`;
}

export function describeReason(reason: RecommendationReason, lang: Lang): string {
  const isFa = lang === "fa";
  switch (reason.kind) {
    case "similar-track":
      return isFa ? `شبیه ${reason.seed.title}` : `Similar to ${reason.seed.title}`;
    case "similar-artist":
      return isFa ? `چون ${reason.seed} را دوست داری` : `Because you like ${reason.seed}`;
    case "favorite-artist":
      return isFa ? "از خواننده‌ای که دوست داری" : "From an artist you like";
    case "artist-catalog":
      return isFa ? `از آثار ${reason.artist}` : `From ${reason.artist}'s catalog`;
    case "tag":
      return isFa ? `سبک ${reason.tag}` : `${reason.tag} you like`;
    case "occasion":
      return OCCASION_NAMES[lang][reason.occasion];
    case "blend":
      return reason.from === "both"
        ? isFa ? "هر دو دوست دارید" : "You both like this artist"
        : reason.from === "you"
          ? isFa ? "از طرف تو" : "From your side"
          : isFa ? "از طرف دوستت" : "From your friend's side";
    case "gift":
      return reason.from === "you"
        ? isFa ? "هدیه: از خواننده‌هایی که دوست داری" : "A gift: by an artist you like"
        : isFa ? "هدیه: از سلیقهٔ دوستت" : "A gift: from your friend's taste";
    case "mood":
      return isFa ? `حال‌وهوای ${reason.mood}` : `${reason.mood} mood`;
    case "country-chart":
    {
      const country = new Intl.DisplayNames([lang], { type: "region" }).of(reason.country) ?? reason.country;
      return isFa ? `محبوب در ${country}` : `popular in ${country}`;
    }
  }
}
