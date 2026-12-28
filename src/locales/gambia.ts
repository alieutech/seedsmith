import type { CustomLocale } from "../locale";

const REGIONS: Record<string, string[]> = {
  Banjul: ["Banjul"],
  "Kanifing Municipality": [
    "Serekunda", "Bakau", "Kanifing", "Kololi", "Kotu", "Fajara", "Bundung", "Latrikunda",
    "Tallinding", "Dippa Kunda", "Manjai Kunda",
  ],
  "West Coast Region": [
    "Brikama", "Sukuta", "Gunjur", "Tanji", "Lamin", "Yundum", "Wellingara", "Brufut",
    "Brusubi", "Bijilo", "Sanyang", "Kartong", "Sibanor", "Bwiam",
  ],
  "North Bank Region": ["Kerewan", "Farafenni", "Barra", "Essau", "Albreda"],
  "Lower River Region": ["Mansa Konko", "Soma", "Pakali Ba", "Kwinella"],
  "Central River Region": ["Janjanbureh", "Kuntaur", "Bansang", "Wassu", "Kaur", "Brikama Ba"],
  "Upper River Region": ["Basse Santa Su", "Fatoto", "Gambissara", "Garawol", "Sabi"],
};

/** The Gambia: names, towns with their regions, streets, phone numbers and the dalasi */
export const gambia: CustomLocale = {
  firstNames: {
    female: [
      "Adama", "Aja", "Amie", "Aminata", "Awa", "Binta", "Fatou", "Fatoumatta", "Haddy", "Hawa",
      "Isatou", "Jainaba", "Kaddy", "Khadijatou", "Kumba", "Maimuna", "Mariama", "Ndey", "Nyima",
      "Oumie", "Penda", "Ramatoulie", "Rohey", "Sainabou", "Satou", "Sirreh", "Tida", "Yassin",
    ],
    male: [
      "Abdoulie", "Alhagie", "Alieu", "Amadou", "Assan", "Baboucarr", "Bakary", "Buba", "Dawda",
      "Demba", "Ebrima", "Essa", "Famara", "Foday", "Ismaila", "Karamo", "Kawsu", "Kebba", "Lamin",
      "Landing", "Malick", "Modou", "Momodou", "Muhammed", "Musa", "Mustapha", "Omar", "Ousman",
      "Pa", "Saikou", "Samba", "Seedy", "Sulayman", "Yankuba", "Yusupha",
    ],
  },
  lastNames: [
    "Badjie", "Bah", "Baldeh", "Barrow", "Bojang", "Camara", "Ceesay", "Cham", "Colley", "Conteh",
    "Dampha", "Danso", "Darboe", "Dibba", "Drammeh", "Faal", "Fatty", "Fofana", "Gassama", "Gaye",
    "Gomez", "Jagne", "Jallow", "Jammeh", "Janneh", "Jarju", "Jatta", "Jawara", "Jobe", "Joof",
    "Kah", "Kanteh", "Keita", "Kinteh", "Krubally", "Kujabi", "Manneh", "Marong", "Mbye", "Mendy",
    "Minteh", "Ndow", "Njie", "Nyang", "Nyassi", "Sabally", "Saho", "Saidy", "Samateh", "Sanneh",
    "Sanyang", "Sarr", "Sawo", "Secka", "Sey", "Sillah", "Singhateh", "Sonko", "Sowe", "Susso",
    "Suwareh", "Touray", "Trawally", "Tunkara",
  ],
  places: Object.entries(REGIONS).flatMap(([state, cities]) =>
    cities.map((city) => ({ city, state })),
  ),
  streets: [
    "Kairaba Avenue", "Bertil Harding Highway", "Sayerr Jobe Avenue", "Independence Drive",
    "Mosque Road", "Pipeline Road", "Atlantic Road", "Garba Jahumpa Road", "Old Cape Road",
    "Marina Parade", "Liberation Street", "Hagan Street", "Coastal Road", "Kombo Sillah Drive",
  ],
  // Seven digits; the first one shows the mobile network
  phoneFormats: ["2", "3", "5", "6", "7", "9"].map((digit) => `+220 ${digit}## ####`),
  country: "The Gambia",
  countryCode: "GM",
  currency: { code: "GMD", name: "Gambian Dalasi", symbol: "D" },
};
