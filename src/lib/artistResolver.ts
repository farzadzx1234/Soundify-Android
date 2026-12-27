/**
 * Smart Cross-Platform Artist Identity Resolver
 *
 * Unifies artist identities across YouTube, SoundCloud, Spotify, and local catalog
 * tracks despite channel/uploader noise ("EXXEN Music", "OğuzCan", "- Topic"),
 * Persian/Arabic vs Latin script differences ("شایان یو" vs "Shayan Yo"),
 * and regional numerals/diacritics ("BLOK۳" vs "Blok3").
 */

import { cleanTitleString, normalizePersianChars } from "./lyricsCleaner";
import type { Track } from "./types";

const PERSIAN_ARABIC_DIGITS: Record<string, string> = {
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
};

const TURKISH_LATIN_MAP: Record<string, string> = {
  "ı": "i", "İ": "i", "ğ": "g", "Ğ": "g", "ş": "s", "Ş": "s",
  "ç": "c", "Ç": "c", "ö": "o", "Ö": "o", "ü": "u", "Ü": "u",
  "ß": "ss", "æ": "ae", "œ": "oe",
};

const AGGREGATOR_CHANNEL_SET = new Set([
  "youtube",
  "soundcloud",
  "spotify",
  "artist",
  "various artists",
  "various",
  "unknown",
  "exxen",
  "exxen music",
  "radio javan",
  "radiojavan",
  "rj",
  "pmc",
  "pmc music",
  "bia2",
  "bia2music",
  "nex1",
  "nex1music",
  "navahang",
  "melobit",
  "musics-fa",
  "musicsfa",
  "music-fa",
  "golsarmusic",
  "rozmusic",
  "tabamusic",
  "upmusics",
  "popmusic",
  "ahangha",
  "mokhtalefmusic",
  "rapfarsi",
  "persian rap",
  "vevo",
  "music",
  "records",
  "tv",
  "هنرمند",
  "خواننده",
  "ناشناس",
  "نامشخص",
  "رادیو جوان",
  "موزیک فا",
  "موزیکفا",
  "آرشیو موزیک فا",
  "آرشیو موزیکفا",
  "گلسار موزیک",
  "رز موزیک",
  "نکس وان",
  "تابا موزیک",
  "آپ موزیک",
  "پاپ موزیک",
]);

export type ArtistStyleFamily =
  | "persian-rap"
  | "persian-pop"
  | "persian-traditional"
  | "hiphop"
  | "pop"
  | "rock"
  | "electronic"
  | "rnb"
  | "acoustic"
  | "classical"
  | "turkish-pop"
  | "unknown";

export interface KnownArtistEntry {
  key: string;
  en: string;
  fa: string;
  aliases: string[];
  styleFamily: ArtistStyleFamily;
}

const KNOWN_ARTIST_DICTIONARY: KnownArtistEntry[] = [
  // Persian Rap / Hip-Hop
  { key: "shayan_yo", en: "Shayan Yo", fa: "شایان یو", aliases: ["shayan yo", "shayanyo", "شایان یو"], styleFamily: "persian-rap" },
  { key: "ho3ein", en: "Ho3ein", fa: "حصین", aliases: ["ho3ein", "hosein", "hossein", "حصین", "حسین"], styleFamily: "persian-rap" },
  { key: "shayea", en: "Shayea", fa: "شایع", aliases: ["shayea", "mohammadreza shayea", "شایع", "محمدرضا شایع"], styleFamily: "persian-rap" },
  { key: "yas", en: "Yas", fa: "یاس", aliases: ["yas", "yastunes", "یاس"], styleFamily: "persian-rap" },
  { key: "reza_pishro", en: "Reza Pishro", fa: "رضا پیشرو", aliases: ["reza pishro", "pishro", "رضا پیشرو", "پیشرو"], styleFamily: "persian-rap" },
  { key: "dorcci", en: "Dorcci", fa: "دورچی", aliases: ["dorcci", "dorci", "دورچی"], styleFamily: "persian-rap" },
  { key: "mehrad_hidden", en: "Mehrad Hidden", fa: "مهراد هیدن", aliases: ["mehrad hidden", "hidden", "مهراد هیدن"], styleFamily: "persian-rap" },
  { key: "sajad_shahi", en: "Sajad Shahi", fa: "سجاد شاهی", aliases: ["sajad shahi", "sajjad shahi", "سجاد شاهی"], styleFamily: "persian-rap" },
  { key: "ali_sorena", en: "Ali Sorena", fa: "علی سورنا", aliases: ["ali sorena", "sorena", "علی سورنا", "سورنا"], styleFamily: "persian-rap" },
  { key: "bahram", en: "Bahram", fa: "بهرام", aliases: ["bahram", "bahram nouraei", "بهرام", "بهرام نورایی"], styleFamily: "persian-rap" },
  { key: "putak", en: "Pooria Putak", fa: "پوریا پوتک", aliases: ["putak", "pooria putak", "پوتک", "پوریا پوتک"], styleFamily: "persian-rap" },
  { key: "hichkas", en: "Hichkas", fa: "هیچکس", aliases: ["hichkas", "soroush lashkari", "هیچکس"], styleFamily: "persian-rap" },
  { key: "khalse", en: "Sepehr Khalse", fa: "سپهر خلسه", aliases: ["khalse", "sepehr khalse", "خلسه", "سپهر خلسه"], styleFamily: "persian-rap" },
  { key: "behzad_leito", en: "Behzad Leito", fa: "بهزاد لیتو", aliases: ["behzad leito", "leito", "بهزاد لیتو", "لیتو"], styleFamily: "persian-rap" },
  { key: "sohrab_mj", en: "Sohrab MJ", fa: "سهراب ام‌جی", aliases: ["sohrab mj", "mj", "سهراب ام جی"], styleFamily: "persian-rap" },
  { key: "sijal", en: "Sijal", fa: "سیجل", aliases: ["sijal", "سیجل"], styleFamily: "persian-rap" },
  { key: "alireza_jj", en: "Alireza JJ", fa: "علیرضا جی‌جی", aliases: ["alireza jj", "jj", "علیرضا جی جی"], styleFamily: "persian-rap" },
  { key: "wantons", en: "The Wantons", fa: "وانتونز", aliases: ["wantons", "the wantons", "وانتونز"], styleFamily: "persian-rap" },
  { key: "zedbazi", en: "Zedbazi", fa: "زدبازی", aliases: ["zedbazi", "زدبازی"], styleFamily: "persian-rap" },
  { key: "arta", en: "Arta", fa: "آرتا", aliases: ["arta", "آرتا"], styleFamily: "persian-rap" },
  { key: "koorosh", en: "Koorosh", fa: "کوروش", aliases: ["koorosh", "koorosh wantons", "کوروش"], styleFamily: "persian-rap" },
  { key: "erfan", en: "Erfan", fa: "عرفان", aliases: ["erfan", "erfan paydar", "عرفان", "عرفان پایدار"], styleFamily: "persian-rap" },
  { key: "fadaei", en: "Fadaei", fa: "فدایی", aliases: ["fadaei", "ashkan fadaei", "فدایی"], styleFamily: "persian-rap" },
  { key: "qaf", en: "Qaf", fa: "قاف", aliases: ["qaf", "ghaf", "قاف"], styleFamily: "persian-rap" },
  { key: "amir_tataloo", en: "Amir Tataloo", fa: "امیر تتلو", aliases: ["amir tataloo", "tataloo", "امیر تتلو", "تتلو"], styleFamily: "persian-rap" },
  { key: "mahyar", en: "MahyaR", fa: "مهیار", aliases: ["mahyar", "مهیار"], styleFamily: "persian-rap" },
  { key: "poori", en: "Poori", fa: "پوری", aliases: ["poori", "godpoori", "پوری"], styleFamily: "persian-rap" },
  { key: "hiphopologist", en: "Hiphopologist", fa: "هیپهاپولوژیست", aliases: ["hiphopologist", "هیپهاپولوژیست"], styleFamily: "persian-rap" },
  { key: "chvrsi", en: "Chvrsi", fa: "چرسی", aliases: ["chvrsi", "charsi", "چرسی"], styleFamily: "persian-rap" },
  { key: "021kid", en: "021kid", fa: "021kid", aliases: ["021kid", "021 kid"], styleFamily: "persian-rap" },
  { key: "021g", en: "021g", fa: "021g", aliases: ["021g", "021 g"], styleFamily: "persian-rap" },
  { key: "sadegh", en: "Sadegh", fa: "صادق", aliases: ["sadegh", "sadegh vahedi", "صادق"], styleFamily: "persian-rap" },
  { key: "tiktak", en: "Tik Taak", fa: "تیک تاک", aliases: ["tik taak", "tiktak", "تیک تاک"], styleFamily: "persian-rap" },
  { key: "gdaal", en: "Gdaal", fa: "جیدال", aliases: ["gdaal", "جیدال"], styleFamily: "persian-rap" },
  { key: "toomaj", en: "Toomaj", fa: "توماج", aliases: ["toomaj", "toomaj salehi", "توماج", "توماج صالحی"], styleFamily: "persian-rap" },
  { key: "hesamtiem", en: "HesamTiem", fa: "حسام تی‌ام", aliases: ["hesamtiem", "hesam tiem", "tiem", "حسام تی ام", "حسام تی‌ام", "تی ام"], styleFamily: "persian-rap" },
  { key: "big_shaggy", en: "Big Shaggy", fa: "بیگ شگی", aliases: ["big shaggy", "بیگ شگی"], styleFamily: "persian-rap" },
  { key: "danzzy", en: "Danzzy", fa: "دنزی", aliases: ["danzzy", "دنزی"], styleFamily: "persian-rap" },
  { key: "kagan", en: "Kagan", fa: "کاگان", aliases: ["kagan", "کاگان"], styleFamily: "persian-rap" },
  { key: "vinak", en: "Vinak", fa: "ویناک", aliases: ["vinak", "ویناک"], styleFamily: "persian-rap" },
  { key: "young_sudden", en: "Young Sudden", fa: "یانگ سادن", aliases: ["young sudden", "یانگ سادن"], styleFamily: "persian-rap" },
  { key: "sina_sae", en: "Sina Sae", fa: "سینا ساعی", aliases: ["sina sae", "سینا ساعی"], styleFamily: "persian-rap" },
  { key: "isam", en: "Isam", fa: "ایسام", aliases: ["isam", "ایسام"], styleFamily: "persian-rap" },
  { key: "sami_low", en: "Sami Low", fa: "سامی لو", aliases: ["sami low", "سامی لو"], styleFamily: "persian-rap" },
  { key: "bamdad", en: "Bamdad", fa: "بامداد", aliases: ["bamdad", "بامداد"], styleFamily: "persian-rap" },
  { key: "ali_owj", en: "Ali Owj", fa: "علی اوج", aliases: ["ali owj", "owj", "علی اوج"], styleFamily: "persian-rap" },
  { key: "saaren", en: "Saaren", fa: "سارن", aliases: ["saaren", "saaren tunes", "سارن"], styleFamily: "persian-pop" },
  { key: "afshin", en: "Afshin", fa: "افشین", aliases: ["afshin", "افشین"], styleFamily: "persian-pop" },
  { key: "fataneh", en: "Fataneh", fa: "فتانه", aliases: ["fataneh", "فتانه"], styleFamily: "persian-pop" },
  { key: "blok3", en: "BLOK3", fa: "BLOK3", aliases: ["blok3", "blok 3", "بلوک ۳", "بلوک 3"], styleFamily: "hiphop" },

  // Persian Traditional / Classical
  { key: "homayoun_shajarian", en: "Homayoun Shajarian", fa: "همایون شجریان", aliases: ["homayoun shajarian", "homayoun", "همایون شجریان"], styleFamily: "persian-traditional" },
  { key: "m_r_shajarian", en: "Mohammad Reza Shajarian", fa: "محمدرضا شجریان", aliases: ["mohammad reza shajarian", "shajarian", "محمدرضا شجریان", "شجریان"], styleFamily: "persian-traditional" },
  { key: "alireza_ghorbani", en: "Alireza Ghorbani", fa: "علیرضا قربانی", aliases: ["alireza ghorbani", "علیرضا قربانی"], styleFamily: "persian-traditional" },
  { key: "salar_aghili", en: "Salar Aghili", fa: "سالار عقیلی", aliases: ["salar aghili", "سالار عقیلی"], styleFamily: "persian-traditional" },
  { key: "chaartaar", en: "Chaartaar", fa: "چارتار", aliases: ["chaartaar", "chartar", "چارتار"], styleFamily: "persian-traditional" },

  // Persian Pop
  { key: "mohsen_chavoshi", en: "Mohsen Chavoshi", fa: "محسن چاوشی", aliases: ["mohsen chavoshi", "chavoshi", "محسن چاوشی", "چاوشی"], styleFamily: "persian-pop" },
  { key: "mohsen_yeganeh", en: "Mohsen Yeganeh", fa: "محسن یگانه", aliases: ["mohsen yeganeh", "محسن یگانه"], styleFamily: "persian-pop" },
  { key: "mohsen_ebrahimzadeh", en: "Mohsen Ebrahimzadeh", fa: "محسن ابراهیم‌زاده", aliases: ["mohsen ebrahimzadeh", "محسن ابراهیم زاده"], styleFamily: "persian-pop" },
  { key: "haamim", en: "Haamim", fa: "حامیم", aliases: ["haamim", "hamim", "حامیم"], styleFamily: "persian-pop" },
  { key: "siavash_ghomayshi", en: "Siavash Ghomayshi", fa: "سیاوش قمیشی", aliases: ["siavash ghomayshi", "ghomayshi", "سیاوش قمیشی", "قمیشی"], styleFamily: "persian-pop" },
  { key: "shadmehr", en: "Shadmehr Aghili", fa: "شادمهر عقیلی", aliases: ["shadmehr", "shadmehr aghili", "شادمهر", "شادمهر عقیلی"], styleFamily: "persian-pop" },
  { key: "ebi", en: "Ebi", fa: "ابی", aliases: ["ebi", "ebrahim hamedi", "ابی"], styleFamily: "persian-pop" },
  { key: "moein", en: "Moein", fa: "معین", aliases: ["moein", "nasrollah moein", "معین"], styleFamily: "persian-pop" },
  { key: "dariush", en: "Dariush", fa: "داریوش", aliases: ["dariush", "dariush eghbali", "داریوش"], styleFamily: "persian-pop" },
  { key: "hayedeh", en: "Hayedeh", fa: "هایده", aliases: ["hayedeh", "haydeh", "هایده"], styleFamily: "persian-pop" },
  { key: "mahasti", en: "Mahasti", fa: "مهستی", aliases: ["mahasti", "مهستی"], styleFamily: "persian-pop" },
  { key: "googoosh", en: "Googoosh", fa: "گوگوش", aliases: ["googoosh", "گوگوش"], styleFamily: "persian-pop" },
  { key: "macan_band", en: "Macan Band", fa: "ماکان بند", aliases: ["macan band", "macan", "ماکان بند"], styleFamily: "persian-pop" },
  { key: "garsha_rezaei", en: "Garsha Rezaei", fa: "گرشا رضایی", aliases: ["garsha rezaei", "گرشا رضایی"], styleFamily: "persian-pop" },
  { key: "sirvan_khosravi", en: "Sirvan Khosravi", fa: "سیروان خسروی", aliases: ["sirvan khosravi", "sirvan", "سیروان خسروی", "سیروان"], styleFamily: "persian-pop" },
  { key: "alireza_talischi", en: "Alireza Talischi", fa: "علیرضا طلیسچی", aliases: ["alireza talischi", "talischi", "علیرضا طلیسچی", "طلیسچی"], styleFamily: "persian-pop" },
  { key: "ali_yasini", en: "Ali Yasini", fa: "علی یاسینی", aliases: ["ali yasini", "علی یاسینی"], styleFamily: "persian-pop" },
  { key: "behnam_bani", en: "Behnam Bani", fa: "بهنام بانی", aliases: ["behnam bani", "بهنام بانی"], styleFamily: "persian-pop" },
  { key: "majid_razavi", en: "Majid Razavi", fa: "مجید رضوی", aliases: ["majid razavi", "مجید رضوی"], styleFamily: "persian-pop" },
  { key: "aron_afshar", en: "Aron Afshar", fa: "آرون افشار", aliases: ["aron afshar", "آرون افشار"], styleFamily: "persian-pop" },
  { key: "shervin_hajipour", en: "Shervin Hajipour", fa: "شروین حاجی‌پور", aliases: ["shervin hajipour", "shervin", "شروین حاجی پور", "شروین"], styleFamily: "persian-pop" },
  { key: "sasy", en: "Sasy", fa: "ساسی", aliases: ["sasy", "sasy mankan", "ساسی"], styleFamily: "persian-pop" },
  { key: "reza_bahram", en: "Reza Bahram", fa: "رضا بهرام", aliases: ["reza bahram", "رضا بهرام"], styleFamily: "persian-pop" },
  { key: "farzad_farzin", en: "Farzad Farzin", fa: "فرزاد فرزین", aliases: ["farzad farzin", "فرزاد فرزین"], styleFamily: "persian-pop" },
  { key: "ehsan_khajeh_amiri", en: "Ehsan Khajeh Amiri", fa: "احسان خواجه‌امیری", aliases: ["ehsan khajeh amiri", "ehsan khajeamiri", "احسان خواجه امیری", "احسان خواجه‌امیری"], styleFamily: "persian-pop" },
  { key: "babak_jahanbakhsh", en: "Babak Jahanbakhsh", fa: "بابک جهانبخش", aliases: ["babak jahanbakhsh", "بابک جهانبخش"], styleFamily: "persian-pop" },
  { key: "reza_sadeghi", en: "Reza Sadeghi", fa: "رضا صادقی", aliases: ["reza sadeghi", "رضا صادقی"], styleFamily: "persian-pop" },
  { key: "morteza_pashaei", en: "Morteza Pashaei", fa: "مرتضی پاشایی", aliases: ["morteza pashaei", "مرتضی پاشایی"], styleFamily: "persian-pop" },
  { key: "xaniar_khosravi", en: "Xaniar Khosravi", fa: "زانیار خسروی", aliases: ["xaniar khosravi", "xaniar", "زانیار خسروی", "زانیار"], styleFamily: "persian-pop" },
  { key: "hojat_ashrafzadeh", en: "Hojat Ashrafzadeh", fa: "حجت اشرف‌زاده", aliases: ["hojat ashrafzadeh", "حجت اشرف زاده", "حجت اشرف‌زاده"], styleFamily: "persian-pop" },
  { key: "masoud_sadeghloo", en: "Masoud Sadeghloo", fa: "مسعود صادقلو", aliases: ["masoud sadeghloo", "مسعود صادقلو"], styleFamily: "persian-pop" },
  { key: "yousef_zamani", en: "Yousef Zamani", fa: "یوسف زمانی", aliases: ["yousef zamani", "یوسف زمانی"], styleFamily: "persian-pop" },
  { key: "evan_band", en: "Evan Band", fa: "ایوان بند", aliases: ["evan band", "ایوان بند"], styleFamily: "persian-pop" },
  { key: "horosh_band", en: "Horosh Band", fa: "هوروش بند", aliases: ["horosh band", "هوروش بند"], styleFamily: "persian-pop" },
  { key: "puzzle_band", en: "Puzzle Band", fa: "پازل بند", aliases: ["puzzle band", "پازل بند"], styleFamily: "persian-pop" },
  { key: "mehdi_yarrahi", en: "Mehdi Yarrahi", fa: "مهدی یراحی", aliases: ["mehdi yarrahi", "مهدی یراحی"], styleFamily: "persian-pop" },
  { key: "hamid_hiraad", en: "Hamid Hiraad", fa: "حمید هیراد", aliases: ["hamid hiraad", "حمید هیراد"], styleFamily: "persian-pop" },
  { key: "moein_z", en: "Moein Z", fa: "معین زد", aliases: ["moein z", "معین زد"], styleFamily: "persian-pop" },

  // Persian Nostalgia Legends
  { key: "omid", en: "Omid", fa: "امید", aliases: ["omid", "omid soltani", "امید"], styleFamily: "persian-pop" },
  { key: "viguen", en: "Viguen", fa: "ویگن", aliases: ["viguen", "ویگن"], styleFamily: "persian-pop" },
  { key: "farhad_mehrad", en: "Farhad Mehrad", fa: "فرهاد مهراد", aliases: ["farhad mehrad", "farhad", "فرهاد مهراد", "فرهاد"], styleFamily: "persian-pop" },
  { key: "fereydoun_foroughi", en: "Fereydoun Foroughi", fa: "فریدون فروغی", aliases: ["fereydoun foroughi", "فریدون فروغی"], styleFamily: "persian-pop" },
  { key: "martik", en: "Martik", fa: "مارتیک", aliases: ["martik", "مارتیک"], styleFamily: "persian-pop" },
  { key: "shohreh", en: "Shohreh", fa: "شهره", aliases: ["shohreh", "shohreh solati", "شهره"], styleFamily: "persian-pop" },
  { key: "leila_forouhar", en: "Leila Forouhar", fa: "لیلا فروهر", aliases: ["leila forouhar", "لیلا فروهر"], styleFamily: "persian-pop" },
  { key: "homeyra", en: "Homeyra", fa: "حمیرا", aliases: ["homeyra", "حمیرا"], styleFamily: "persian-pop" },

  // Turkish Pop / Rap
  { key: "berkay_acar", en: "Berkay ACAR", fa: "Berkay ACAR", aliases: ["berkay acar"], styleFamily: "turkish-pop" },
  { key: "semicenk", en: "Semicenk", fa: "Semicenk", aliases: ["semicenk"], styleFamily: "turkish-pop" },
  { key: "lvbel_c5", en: "Lvbel C5", fa: "Lvbel C5", aliases: ["lvbel c5", "lvbelc5"], styleFamily: "turkish-pop" },
  { key: "uzi", en: "UZI", fa: "UZI", aliases: ["uzi"], styleFamily: "turkish-pop" },
  { key: "cakal", en: "cakal", fa: "cakal", aliases: ["cakal", "çakal"], styleFamily: "turkish-pop" },
  { key: "sefo", en: "Sefo", fa: "Sefo", aliases: ["sefo"], styleFamily: "turkish-pop" },
  { key: "tarkan", en: "Tarkan", fa: "Tarkan", aliases: ["tarkan"], styleFamily: "turkish-pop" },

  // Classic Foreign Pop / R&B / Rock
  { key: "michael_jackson", en: "Michael Jackson", fa: "Michael Jackson", aliases: ["michael jackson"], styleFamily: "pop" },
  { key: "prince", en: "Prince", fa: "Prince", aliases: ["prince"], styleFamily: "pop" },
  { key: "madonna", en: "Madonna", fa: "Madonna", aliases: ["madonna"], styleFamily: "pop" },
  { key: "whitney_houston", en: "Whitney Houston", fa: "Whitney Houston", aliases: ["whitney houston"], styleFamily: "rnb" },
  { key: "george_michael", en: "George Michael", fa: "George Michael", aliases: ["george michael"], styleFamily: "pop" },
  { key: "phil_collins", en: "Phil Collins", fa: "Phil Collins", aliases: ["phil collins"], styleFamily: "pop" },
  { key: "elton_john", en: "Elton John", fa: "Elton John", aliases: ["elton john"], styleFamily: "pop" },
  { key: "modern_talking", en: "Modern Talking", fa: "Modern Talking", aliases: ["modern talking"], styleFamily: "pop" },
  { key: "stevie_wonder", en: "Stevie Wonder", fa: "Stevie Wonder", aliases: ["stevie wonder"], styleFamily: "rnb" },
  { key: "lionel_richie", en: "Lionel Richie", fa: "Lionel Richie", aliases: ["lionel richie"], styleFamily: "rnb" },
  { key: "eagles", en: "Eagles", fa: "Eagles", aliases: ["eagles", "the eagles"], styleFamily: "rock" },
  { key: "queen", en: "Queen", fa: "Queen", aliases: ["queen"], styleFamily: "rock" },
  { key: "pink_floyd", en: "Pink Floyd", fa: "Pink Floyd", aliases: ["pink floyd"], styleFamily: "rock" },
  { key: "fleetwood_mac", en: "Fleetwood Mac", fa: "Fleetwood Mac", aliases: ["fleetwood mac"], styleFamily: "rock" },
  { key: "the_beatles", en: "The Beatles", fa: "The Beatles", aliases: ["the beatles", "beatles"], styleFamily: "rock" },
  { key: "led_zeppelin", en: "Led Zeppelin", fa: "Led Zeppelin", aliases: ["led zeppelin"], styleFamily: "rock" },
  { key: "scorpions", en: "Scorpions", fa: "Scorpions", aliases: ["scorpions"], styleFamily: "rock" },
  { key: "bon_jovi", en: "Bon Jovi", fa: "Bon Jovi", aliases: ["bon jovi"], styleFamily: "rock" },
  { key: "nirvana", en: "Nirvana", fa: "Nirvana", aliases: ["nirvana"], styleFamily: "rock" },
  { key: "metallica", en: "Metallica", fa: "Metallica", aliases: ["metallica"], styleFamily: "rock" },

  // International Hip-Hop / Pop / Rock / Electronic / R&B
  { key: "eminem", en: "Eminem", fa: "Eminem", aliases: ["eminem", "slim shady"], styleFamily: "hiphop" },
  { key: "drake", en: "Drake", fa: "Drake", aliases: ["drake"], styleFamily: "hiphop" },
  { key: "kendrick_lamar", en: "Kendrick Lamar", fa: "Kendrick Lamar", aliases: ["kendrick lamar", "k.dot"], styleFamily: "hiphop" },
  { key: "travis_scott", en: "Travis Scott", fa: "Travis Scott", aliases: ["travis scott"], styleFamily: "hiphop" },
  { key: "post_malone", en: "Post Malone", fa: "Post Malone", aliases: ["post malone"], styleFamily: "hiphop" },
  { key: "dr_dre", en: "Dr. Dre", fa: "Dr. Dre", aliases: ["dr. dre", "dr dre"], styleFamily: "hiphop" },
  { key: "j_cole", en: "J. Cole", fa: "J. Cole", aliases: ["j. cole", "j cole"], styleFamily: "hiphop" },
  { key: "the_weeknd", en: "The Weeknd", fa: "The Weeknd", aliases: ["the weeknd", "weeknd"], styleFamily: "rnb" },
  { key: "billie_eilish", en: "Billie Eilish", fa: "Billie Eilish", aliases: ["billie eilish"], styleFamily: "pop" },
  { key: "taylor_swift", en: "Taylor Swift", fa: "Taylor Swift", aliases: ["taylor swift"], styleFamily: "pop" },
  { key: "dua_lipa", en: "Dua Lipa", fa: "Dua Lipa", aliases: ["dua lipa"], styleFamily: "pop" },
  { key: "adele", en: "Adele", fa: "Adele", aliases: ["adele"], styleFamily: "pop" },
  { key: "lana_del_rey", en: "Lana Del Rey", fa: "Lana Del Rey", aliases: ["lana del rey"], styleFamily: "pop" },
  { key: "bad_bunny", en: "Bad Bunny", fa: "Bad Bunny", aliases: ["bad bunny"], styleFamily: "pop" },
  { key: "coldplay", en: "Coldplay", fa: "Coldplay", aliases: ["coldplay"], styleFamily: "rock" },
  { key: "linkin_park", en: "Linkin Park", fa: "Linkin Park", aliases: ["linkin park"], styleFamily: "rock" },
  { key: "daft_punk", en: "Daft Punk", fa: "Daft Punk", aliases: ["daft punk"], styleFamily: "electronic" },
];

const ALIAS_LOOKUP = new Map<string, KnownArtistEntry>();
for (const entry of KNOWN_ARTIST_DICTIONARY) {
  for (const alias of entry.aliases) {
    ALIAS_LOOKUP.set(canonicalizeArtistString(alias), entry);
  }
}

export function canonicalizeArtistString(raw: string): string {
  if (!raw) return "";
  let s = raw
    .replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_ARABIC_DIGITS[ch] ?? ch)
    .replace(/[ıİğĞşŞçÇöÖüÜßæœ]/g, (ch) => TURKISH_LATIN_MAP[ch] ?? ch)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[®™©]/g, " ")
    .replace(/\u200c/g, " ");

  s = normalizePersianChars(s).toLowerCase();
  return s.replace(/\s+/g, " ").trim();
}

export function cleanSingleArtistToken(raw: string): string {
  if (!raw) return "";
  let s = raw
    .replace(/\s*-\s*topic$/i, "")
    .replace(/\s*vevo$/i, "")
    .replace(/\b(?:official\s*(?:channel|music|audio|video)?|channel|records|music\s*group|رسمی)\b/giu, " ")
    .replace(/[®™©]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // Keep only the primary artist before collaboration separators
  const primaryMatch = s.split(/\s+(?:feat\.?|ft\.?|featuring|vs\.?|with|x|و)\s+|\s*[,،&×]\s*/i);
  if (primaryMatch[0] && primaryMatch[0].trim().length >= 2) {
    s = primaryMatch[0].trim();
  }
  return s;
}

export function isAggregatorOrGenericChannel(rawName: string): boolean {
  const norm = canonicalizeArtistString(rawName);
  if (!norm || norm.length <= 1) return true;
  if (AGGREGATOR_CHANNEL_SET.has(norm)) return true;
  if (
    /\b(?:radio\s*javan|exxen|vevo|topic|lyrics?|fan\s*page|remix|slowed|reverb|records|entertainment|channel|official\s*(?:tv|channel)|music\s*(?:tv|hub|world|channel))\b/i.test(
      norm,
    ) ||
    /(?:موزیک[\s\u200c_-]*فا|گلسار[\s\u200c_-]*موزیک|نکس[\s\u200c_-]*وان|رز[\s\u200c_-]*موزیک|تابا[\s\u200c_-]*موزیک|آپ[\s\u200c_-]*موزیک|پاپ[\s\u200c_-]*موزیک|musics?[\s_-]*fa|golsar[\s_-]*music|nex1[\s_-]*music|roz[\s_-]*music|taba[\s_-]*music|up[\s_-]*musics?|pop[\s_-]*music)/i.test(
      rawName,
    )
  ) {
    return true;
  }
  return false;
}

const PERSIAN_CONSONANTS: Record<string, string> = {
  ب: "b", پ: "p", ت: "t", ط: "t", ث: "s", س: "s", ص: "s",
  ج: "j", چ: "ch", ح: "h", ه: "h", خ: "kh", د: "d",
  ذ: "z", ز: "z", ر: "r", ژ: "zh", ش: "sh", ظ: "z", ض: "z",
  ع: "a", غ: "gh", ق: "gh", ف: "f", ک: "k", گ: "g",
  ل: "l", م: "m", ن: "n", و: "v", ی: "y", ا: "a",
};

export function toPhoneticSkeleton(raw: string): string {
  const norm = canonicalizeArtistString(cleanSingleArtistToken(raw));
  if (!norm) return "";

  const known = ALIAS_LOOKUP.get(norm);
  if (known) return known.key;

  let out = "";
  for (const ch of norm) {
    if (ch >= "0" && ch <= "9") {
      out += ch;
    } else if (ch >= "a" && ch <= "z") {
      out += ch;
    } else if (PERSIAN_CONSONANTS[ch]) {
      out += PERSIAN_CONSONANTS[ch];
    }
  }
  // Collapse doubled characters and vowel differences ("aa"->"a", "ee"->"i", "oo"->"u", drop internal weak vowels)
  const unified = out
    .replace(/([a-z0-9])\1+/g, "$1")
    .replace(/ph/g, "f")
    .replace(/qu|ck/g, "k")
    .replace(/w/g, "v")
    .replace(/y/g, "i")
    .replace(/[aeiou]/g, "");

  return unified.length >= 2 ? unified : out;
}

export function extractTrueArtist(
  track: Pick<Track, "title" | "titleFa" | "artistName" | "artistNameFa">,
): {
  displayName: string;
  displayNameFa?: string;
  canonicalKey: string;
} {
  const rawArtist = cleanSingleArtistToken(track.artistName || "");
  const rawArtistFa = cleanSingleArtistToken(track.artistNameFa || "");
  const cleanTitle = cleanTitleString(track.title || "");
  const cleanTitleFa = cleanTitleString(track.titleFa || "");

  let resolvedDisplay = rawArtist || rawArtistFa;
  let resolvedDisplayFa = rawArtistFa || undefined;

  // Check if title follows "Artist - Song" (common across YouTube, SoundCloud, Telegram/web mirrors)
  const titleParts = cleanTitle.split(/\s*[-–—|:]\s*/);
  if (titleParts.length >= 2) {
    const leftRaw = cleanSingleArtistToken(titleParts[0] || "");
    const rightRaw = cleanSingleArtistToken(titleParts.slice(1).join(" - "));
    const leftNorm = canonicalizeArtistString(leftRaw);
    const rightNorm = canonicalizeArtistString(rightRaw);
    const artistNorm = canonicalizeArtistString(rawArtist);

    const isLeftKnown = ALIAS_LOOKUP.has(leftNorm);
    const isLeftValidHeader =
      leftRaw.length >= 2 &&
      leftRaw.length <= 28 &&
      leftRaw.split(/\s+/).length <= 3 &&
      !/^(?:part|ep|track|vol|remix|intro|outro)\b/i.test(leftRaw);

    if (artistNorm && leftNorm && artistNorm === leftNorm) {
      resolvedDisplay = rawArtist;
    } else if (artistNorm && rightNorm && artistNorm === rightNorm) {
      resolvedDisplay = rightRaw;
    } else if (isAggregatorOrGenericChannel(rawArtist)) {
      if (isLeftValidHeader) {
        resolvedDisplay = leftRaw;
      }
    } else if (
      isLeftValidHeader &&
      (isLeftKnown ||
        (!artistNorm.includes(leftNorm) &&
          !leftNorm.includes(artistNorm) &&
          Boolean(rightRaw) &&
          !/^\d+$/.test(rightRaw) &&
          // Typical YouTube uploader channel override check (single handle/camelCase or channel marker)
          (/[®™©]|music|tv|channel|official|audio/i.test(track.artistName || "") ||
            /^[^\s]+$/.test((track.artistName || "").trim()) && /^[A-Za-z0-9]+$/.test(leftRaw.trim()))))
    ) {
      resolvedDisplay = leftRaw;
    }
  }

  // Also check titleFa if title had no split
  if (isAggregatorOrGenericChannel(resolvedDisplay) && cleanTitleFa.includes("-")) {
    const faParts = cleanTitleFa.split(/\s*[-–—|:]\s*/);
    const faLeft = cleanSingleArtistToken(faParts[0] || "");
    if (faLeft.length >= 2 && faLeft.length <= 28) {
      resolvedDisplay = faLeft;
      resolvedDisplayFa = faLeft;
    }
  }

  const finalNorm = canonicalizeArtistString(resolvedDisplay);
  const known = ALIAS_LOOKUP.get(finalNorm) || ALIAS_LOOKUP.get(canonicalizeArtistString(resolvedDisplayFa || ""));
  if (known) {
    return {
      displayName: known.en,
      displayNameFa: known.fa,
      canonicalKey: known.key,
    };
  }

  const skeleton = toPhoneticSkeleton(resolvedDisplay || resolvedDisplayFa || "");
  return {
    displayName: resolvedDisplay || resolvedDisplayFa || "Artist",
    displayNameFa: resolvedDisplayFa || resolvedDisplay || undefined,
    canonicalKey: skeleton || finalNorm || "unknown",
  };
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) || 0;
    if (count > 0) {
      matches++;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * matches) / (a.length + b.length - 2);
}

export interface ArtistCluster {
  key: string;
  displayName: string;
  displayNameFa?: string;
  tracks: Track[];
}

/**
 * Groups tracks belonging to the same underlying artist across scripts/platforms,
 * merging phonetic skeletons with Dice similarity >= 0.80.
 */
export function clusterTracksByArtist(tracks: Track[]): ArtistCluster[] {
  const clusters: ArtistCluster[] = [];

  for (const track of tracks) {
    const info = extractTrueArtist(track);
    if (!info.canonicalKey || info.canonicalKey === "unknown") continue;

    let target = clusters.find(
      (c) =>
        c.key === info.canonicalKey ||
        diceSimilarity(c.key, info.canonicalKey) >= 0.80,
    );

    if (!target) {
      target = {
        key: info.canonicalKey,
        displayName: info.displayName,
        displayNameFa: info.displayNameFa,
        tracks: [],
      };
      clusters.push(target);
    } else {
      // Prefer Persian display name when encountered across mixed script tracks
      if (!target.displayNameFa && info.displayNameFa) {
        target.displayNameFa = info.displayNameFa;
      }
      if (/^[^\x00-\x7F]+$/.test(target.displayName) && /^[\x20-\x7E]+$/.test(info.displayName)) {
        target.displayName = info.displayName;
      }
    }

    if (!target.tracks.some((t) => t.id === track.id)) {
      target.tracks.push(track);
    }
  }

  return clusters;
}

const PROTECTED_DOT_ABBR_RE = /\b(dr|mr|mrs|ms|st|jr|sr|dj|vol|pt|no|b\.o\.b|m\.i\.a|n\.w\.a|a\.r|k\.dot)\./gi;
const DOT_TOKEN_PLACEHOLDER = "\uE000";

function protectDottedArtistNames(input: string): string {
  let out = input;
  // Protect well-known dotted stage names / acronyms (multi-dot like M.I.A., A.R., B.o.B, N.W.A, S.H.)
  out = out.replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]?/g, (m) => m.replace(/\./g, DOT_TOKEN_PLACEHOLDER));
  // Protect titles/prefixes like Dr. Dre, Mr. Probz, St. Vincent, Jr., Sr.
  out = out.replace(PROTECTED_DOT_ABBR_RE, (m) => m.replace(/\./g, DOT_TOKEN_PLACEHOLDER));
  // Protect single-letter initials followed by dot + space + name (e.g., "J. Cole", "R. Kelly", "A. B.")
  out = out.replace(/(^|[\s,&/;|(])([A-Za-z])\.(?=\s|$)/g, `$1$2${DOT_TOKEN_PLACEHOLDER}`);
  // Protect dotted initials like "K.Dot" / "B.o.B" (single letter dot letter)
  out = out.replace(/(^|[\s,&/;|(])([A-Za-z])\.(?=[A-Za-z])/g, (full, pre, ch, offset, str) => {
    const rest = str.slice(offset + full.length);
    const nextWord = rest.match(/^[A-Za-z]+/)?.[0] || "";
    // If right side is short (e.g. "o", "R", "Dot") or preceded by single letter, keep the dot protected
    if (nextWord.length <= 3) {
      return `${pre}${ch}${DOT_TOKEN_PLACEHOLDER}`;
    }
    return full;
  });
  return out;
}

function restoreDottedArtistNames(input: string): string {
  return input.replaceAll(DOT_TOKEN_PLACEHOLDER, ".");
}

function stripArtistNoiseForSplit(raw: string): string {
  const cleaned = raw
    .replace(/\s*-\s*topic$/i, "")
    .replace(/\s*vevo$/i, "")
    .replace(/\b(?:official\s*(?:channel|music|audio|video)?|channel|records|music\s*group|رسمی)\b/giu, " ")
    .replace(/[®™©]/g, "")
    .replace(/^[\s.,،&·•×x/+;|—–-]+|[\s,،&·•×x/+;|—–-]+$/giu, "")
    .replace(/\s+/g, " ")
    .trim();
  // Preserve trailing dot on dotted acronyms/initials like "M.I.A.", "T.I.", "Jr.", "Sr."
  if (/(?:^|[\s.])(?:[A-Za-z]|[Jj]r|[Ss]r|[Dd]r|[Mm]r)\.$/.test(cleaned)) {
    return cleaned;
  }
  return cleaned.replace(/\.+$/, "").trim();
}

function extractFeaturedSegmentsFromTitle(rawTitle: string): string[] {
  if (!rawTitle) return [];
  const results: string[] = [];
  // Match "(feat. A & B)", "[ft. A, B]", "(with A)", or trailing "feat. A & B"
  const parenRe = /[([](?:feat\.?|ft\.?|featuring|with|prod\.?\s*by)\s+([^)\]]+)[)\]]/giu;
  let m: RegExpExecArray | null;
  while ((m = parenRe.exec(rawTitle)) !== null) {
    if (m[1]) results.push(m[1].trim());
  }
  const tailMatch = rawTitle.match(/\s+(?:feat\.?|ft\.?|featuring)\s+([^([|—–-]+?)(?:\s*[([|]|$)/iu);
  if (tailMatch?.[1]) {
    results.push(tailMatch[1].trim());
  }
  return results;
}

/**
 * Splits multi-artist strings (and optional title featured credits) into clean, deduplicated artist names
 * while protecting dotted names/initials like "Dr. Dre", "A.R. Rahman", "J. Cole", "M.I.A.", "B.o.B".
 */
export function splitTrackArtists(rawArtist: string, rawTitle?: string): string[] {
  const sources: string[] = [];
  if (rawArtist && rawArtist.trim()) {
    sources.push(rawArtist.trim());
  }
  if (rawTitle && rawTitle.trim()) {
    for (const seg of extractFeaturedSegmentsFromTitle(rawTitle)) {
      sources.push(seg);
    }
  }
  if (sources.length === 0) return [];

  const splitRe =
    /\s+(?:feat\.?|ft\.?|featuring|with|vs\.?|and(?!\s+the\b)|x|و)\s+|\s*(?:[,،&·•×/+;|]|\s+\.\s+)\s*|\s*\.\s*(?=[A-Za-z0-9\u0600-\u06FF]{3,})/giu;

  const collected: string[] = [];
  const seenKeys = new Set<string>();

  const pushCandidate = (rawToken: string) => {
    const restored = restoreDottedArtistNames(rawToken);
    const cleaned = stripArtistNoiseForSplit(restored);
    if (!cleaned || cleaned.length < 2) return;
    if (/^\d+$/.test(cleaned)) return;
    const normKey = canonicalizeArtistString(cleaned);
    if (!normKey || normKey === "unknown") return;
    const known = ALIAS_LOOKUP.get(normKey);
    const dedupeKey = known ? known.key : normKey;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    collected.push(cleaned);
  };

  for (const src of sources) {
    const safeSrc = protectDottedArtistNames(src);
    const parts = safeSrc.split(splitRe);
    for (const part of parts) {
      pushCandidate(part);
    }
  }

  // Filter out pure aggregator channels when real artists are present
  const nonAggregators = collected.filter((name) => !isAggregatorOrGenericChannel(name));
  const finalList = nonAggregators.length > 0 ? nonAggregators : collected;
  return finalList.slice(0, 8);
}

/**
 * Infers the musical style family from known artist taxonomy across Persian & international artists.
 * Used as a fallback when external streams (YouTube/SoundCloud/Spotify) lack reliable genre metadata.
 */
export function getKnownArtistDictionary(): readonly KnownArtistEntry[] {
  return KNOWN_ARTIST_DICTIONARY;
}

export function inferArtistStyleFamily(rawArtist: string, rawTitle?: string): ArtistStyleFamily {
  const candidates = splitTrackArtists(rawArtist || "", rawTitle);
  for (const name of candidates) {
    const norm = canonicalizeArtistString(name);
    const known = ALIAS_LOOKUP.get(norm);
    if (known?.styleFamily && known.styleFamily !== "unknown") {
      return known.styleFamily;
    }
  }
  const direct = ALIAS_LOOKUP.get(canonicalizeArtistString(rawArtist || ""));
  if (direct?.styleFamily) return direct.styleFamily;
  return "unknown";
}
