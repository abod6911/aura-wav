export interface GenreCardMeta {
  query: string;
  arName: string;
  enName: string;
  arSubtitle: string;
  enSubtitle: string;
  color: string;       // Primary Spotify matte tile color (hex)
  heroFrom: string;    // Top hero gradient color (hex)
  heroMid: string;     // Mid hero gradient color (hex)
}

export const SPOTIFY_GENRES: GenreCardMeta[] = [
  {
    query: 'Arabic',
    arName: 'موسيقى عربية',
    enName: 'Arabic Hits',
    arSubtitle: 'أحدث وأشهر الأغاني العربية والشرقية',
    enSubtitle: 'Top Arabic hits and regional favorites',
    color: '#450AF5',
    heroFrom: '#450AF5',
    heroMid: '#24087A',
  },
  {
    query: 'Pop',
    arName: 'بوب عالمي',
    enName: 'Global Pop',
    arSubtitle: 'أقوى أغاني البوب العالمية والترند',
    enSubtitle: 'Chart-topping global pop anthems',
    color: '#8D67AB',
    heroFrom: '#8D67AB',
    heroMid: '#432D54',
  },
  {
    query: 'Hip-Hop',
    arName: 'هيب هوب وراب',
    enName: 'Hip-Hop & Rap',
    arSubtitle: 'راب عالمي وتراب وإيقاعات الشارع',
    enSubtitle: 'Heavy beats, rap, and trap essentials',
    color: '#BA5D07',
    heroFrom: '#BA5D07',
    heroMid: '#562903',
  },
  {
    query: 'R&B',
    arName: 'R&B وسول',
    enName: 'R&B & Soul',
    arSubtitle: 'أجواء دافئة وأصوات سول عذبة',
    enSubtitle: 'Smooth R&B grooves and soulful vocals',
    color: '#DC148C',
    heroFrom: '#C2137B',
    heroMid: '#570838',
  },
  {
    query: 'EDM',
    arName: 'إلكترونيك و EDM',
    enName: 'EDM & Dance',
    arSubtitle: 'موسيقى هاوس وإلكترونيك وطاقة عالية',
    enSubtitle: 'High-energy dance, house, and electronic',
    color: '#006450',
    heroFrom: '#007A62',
    heroMid: '#00342A',
  },
  {
    query: 'Rock',
    arName: 'روك وبديل',
    enName: 'Rock & Alternative',
    arSubtitle: 'كلاسيكيات الروك والبديل الحديث',
    enSubtitle: 'Classic guitars and modern alternative',
    color: '#E91429',
    heroFrom: '#C41224',
    heroMid: '#560810',
  },
  {
    query: 'Khaleeji',
    arName: 'خليجي',
    enName: 'Khaleeji',
    arSubtitle: 'جلسات وأغاني خليجية أصيلة وحديثة',
    enSubtitle: 'Gulf melodies and classic sessions',
    color: '#1E3264',
    heroFrom: '#233C7A',
    heroMid: '#101B38',
  },
  {
    query: 'Arabic Hip-Hop',
    arName: 'راب عربي',
    enName: 'Arabic Hip-Hop',
    arSubtitle: 'ويجز، بابلو، وعفروتو وأقوى تراب عربي',
    enSubtitle: 'Modern Arabic rap, trap, and drill',
    color: '#27856A',
    heroFrom: '#27856A',
    heroMid: '#113B2F',
  },
  {
    query: 'Tarab',
    arName: 'طرب أصيل',
    enName: 'Classic Tarab',
    arSubtitle: 'روائع الزمن الجميل وأصوات الطرب',
    enSubtitle: 'Timeless Arabic classics and tarab',
    color: '#B02897',
    heroFrom: '#A3228B',
    heroMid: '#4A0F3F',
  },
  {
    query: 'Chill',
    arName: 'هادئ واسترخاء',
    enName: 'Chill & Melodic',
    arSubtitle: 'ألحان هادئة للتركيز والاسترخاء',
    enSubtitle: 'Laid-back, melodic, and late-night vibes',
    color: '#477D95',
    heroFrom: '#477D95',
    heroMid: '#1F3A46',
  },
  {
    query: 'Latin',
    arName: 'لاتيني وعالمي',
    enName: 'Latin & Afrobeats',
    arSubtitle: 'ريغيتون وإيقاعات لاتينية حماسية',
    enSubtitle: 'Latin heat, reggaeton, and global rhythms',
    color: '#E13300',
    heroFrom: '#C72D00',
    heroMid: '#591400',
  },
  {
    query: 'Liked Songs',
    arName: 'مختارات الأستوديو',
    enName: 'Curated Favorites',
    arSubtitle: 'أبرز الأغاني المختارة في مكتبتك',
    enSubtitle: 'Handpicked favorites from your library',
    color: '#503750',
    heroFrom: '#644264',
    heroMid: '#2B1C2B',
  },
];

export function findGenreMeta(genreQuery: string): GenreCardMeta | null {
  if (!genreQuery) return null;
  const g = genreQuery.trim().toLowerCase();
  const exact = SPOTIFY_GENRES.find(
    (item) =>
      item.query.toLowerCase() === g ||
      item.arName.toLowerCase() === g ||
      item.enName.toLowerCase() === g
  );
  if (exact) return exact;
  if (g.includes('arabic') && (g.includes('hip') || g.includes('rap'))) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Arabic Hip-Hop') || null;
  }
  if (g.includes('khaleeji') || g.includes('خليجي')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Khaleeji') || null;
  }
  if (g.includes('tarab') || g.includes('طرب')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Tarab') || null;
  }
  if (g.includes('arabic') || g.includes('عربي')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Arabic') || null;
  }
  if (g.includes('hip') || g.includes('rap') || g.includes('trap')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Hip-Hop') || null;
  }
  if (g.includes('r&b') || g.includes('soul')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'R&B') || null;
  }
  if (g.includes('edm') || g.includes('dance') || g.includes('electronic') || g.includes('house')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'EDM') || null;
  }
  if (g.includes('rock') || g.includes('alternative') || g.includes('metal')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Rock') || null;
  }
  if (g.includes('chill') || g.includes('melodic') || g.includes('acoustic') || g.includes('jazz')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Chill') || null;
  }
  if (g.includes('latin') || g.includes('afro') || g.includes('reggaeton')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Latin') || null;
  }
  if (g.includes('pop')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Pop') || null;
  }
  if (g.includes('liked') || g.includes('favorites')) {
    return SPOTIFY_GENRES.find((x) => x.query === 'Liked Songs') || null;
  }
  return null;
}
