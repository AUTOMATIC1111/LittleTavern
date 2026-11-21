export const MAJOR_CARDS = [
  { index: 0, roman: '0', name: 'The Fool', file: '00-the-fool.png' },
  { index: 1, roman: 'I', name: 'The Magician', file: '01-the-magician.png' },
  { index: 2, roman: 'II', name: 'The High Priestess', file: '02-the-high-priestess.png' },
  { index: 3, roman: 'III', name: 'The Empress', file: '03-the-empress.png' },
  { index: 4, roman: 'IV', name: 'The Emperor', file: '04-the-emperor.png' },
  { index: 5, roman: 'V', name: 'The Hierophant', file: '05-the-hierophant.png' },
  { index: 6, roman: 'VI', name: 'The Lovers', file: '06-the-lovers.png' },
  { index: 7, roman: 'VII', name: 'The Chariot', file: '07-the-chariot.png' },
  { index: 8, roman: 'VIII', name: 'Strength', file: '08-strength.png' },
  { index: 9, roman: 'IX', name: 'The Hermit', file: '09-the-hermit.png' },
  { index: 10, roman: 'X', name: 'Wheel of Fortune', file: '10-wheel-of-fortune.png' },
  { index: 11, roman: 'XI', name: 'Justice', file: '11-justice.png' },
  { index: 12, roman: 'XII', name: 'The Hanged Man', file: '12-the-hanged-man.png' },
  { index: 13, roman: 'XIII', name: 'Death', file: '13-death.png' },
  { index: 14, roman: 'XIV', name: 'Temperance', file: '14-temperance.png' },
  { index: 15, roman: 'XV', name: 'The Devil', file: '15-the-devil.png' },
  { index: 16, roman: 'XVI', name: 'The Tower', file: '16-the-tower.png' },
  { index: 17, roman: 'XVII', name: 'The Star', file: '17-the-star.png' },
  { index: 18, roman: 'XVIII', name: 'The Moon', file: '18-the-moon.png' },
  { index: 19, roman: 'XIX', name: 'The Sun', file: '19-the-sun.png' },
  { index: 20, roman: 'XX', name: 'Judgement', file: '20-judgement.png' },
  { index: 21, roman: 'XXI', name: 'The World', file: '21-the-world.png' }
];

const MINOR_RANKS = ['Ace', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Page', 'Knight', 'Queen', 'King'];
const MINOR_SUITS = ['Wands', 'Cups', 'Swords', 'Pentacles'];
const MINOR_NUMERALS = ['A', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'P', 'Kn', 'Q', 'K'];
const MINOR_ARABIC = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14'];

const MINOR_CARDS = MINOR_SUITS.flatMap((suit, suitIndex) => MINOR_RANKS.map((rank, rankIndex) => {
  const index = 22 + suitIndex * MINOR_RANKS.length + rankIndex;
  return {
    index,
    roman: MINOR_NUMERALS[rankIndex],
    arabic: MINOR_ARABIC[rankIndex],
    rank,
    suit,
    numberless: rank === 'Ace' || rank === 'Page' || rank === 'Knight' || rank === 'Queen' || rank === 'King',
    name: `${rank} of ${suit}`,
    file: `${String(index).padStart(2, '0')}-${rank.toLowerCase()}-of-${suit.toLowerCase()}.png`
  };
}));

export const CARDS = [...MAJOR_CARDS, ...MINOR_CARDS];

export const STYLES = [
  { id: 'gem2-royal-filigree', family: 'gem2', source: 'Gemini 4 Hydrogen 2', name: 'Royal Filigree Corners', cls: 'design-8' },
  { id: 'gem2-bold-editorial', family: 'gem2', source: 'Gemini 4 Hydrogen 2', name: 'Bold Editorial Vogue', cls: 'design-2' },
  { id: 'gem1-art-deco', family: 'gem1', source: 'Gemini 4 Hydrogen 1', name: 'Art Deco Metropolis', cls: 'design-3' },
  { id: 'gem2-crimson-gold', family: 'gem2', source: 'Gemini 4 Hydrogen 2', name: 'Crimson & Gold Imperial', cls: 'design-10' },
  { id: 'gem2-mystic-ribbon', family: 'gem2', source: 'Gemini 4 Hydrogen 2', name: 'Mystic Floating Ribbon', cls: 'design-11' },
  { id: 'gem1-celestial-arch', family: 'gem1', source: 'Gemini 4 Hydrogen 1', name: 'Golden Celestial Arch', cls: 'design-4' },
  { id: 'gem1-frost-pill', family: 'gem1', source: 'Gemini 4 Hydrogen 1', name: 'Translucent Frost Pill', cls: 'design-5' },
  { id: 'gem1-nouveau-curve', family: 'gem1', source: 'Gemini 4 Hydrogen 1', name: 'Art Nouveau Curve', cls: 'design-8' },
  { id: 'gem1-crimson-velvet', family: 'gem1', source: 'Gemini 4 Hydrogen 1', name: 'Crimson Velvet Ribbon', cls: 'design-17' },
  { id: 'claude-corner-seals', family: 'claude', source: 'Claude Haiku 5.5', name: 'Corner Seals', cls: 'd18' },
  { id: 'deepseek-classic', family: 'deepseek-html', source: 'DeepSeek · 22 studies', name: 'Classic Tarot (White Border)', cls: 'design-18' },
  { id: 'deepseek-space-void', family: 'deepseek-html', source: 'DeepSeek · 22 studies', name: 'Space Void', cls: 'design-20' },
  { id: 'sol62-ivory-index', family: 'gpt62sol', source: 'GPT-6.2 Sol Max', name: 'Ivory Index', cls: 'ivory', arabic: true },
  { id: 'sol62-obsidian-cut', family: 'gpt62sol', source: 'GPT-6.2 Sol Max', name: 'Obsidian Cut', cls: 'obsidian' },
  { id: 'sol62-deco-nocturne', family: 'gpt62sol', source: 'GPT-6.2 Sol Max', name: 'Deco Nocturne', cls: 'deco' },
  { id: 'sol62-type-foundry', family: 'gpt62sol', source: 'GPT-6.2 Sol Max', name: 'Type Foundry', cls: 'foundry', arabic: true },
  { id: 'luna-obsidian', family: 'gptluna', source: 'GPT-6 Luna Max', name: 'Obsidian', cls: 'obsidian', dataStyle: 'obsidian' },
  { id: 'luna-undertow', family: 'gptluna', source: 'GPT-6 Luna Max', name: 'Undertow', cls: 'undertow', dataStyle: 'undertow' },
  { id: 'luna-starfield', family: 'gptluna', source: 'GPT-6 Luna Max', name: 'Starfield', cls: 'starfield', dataStyle: 'starfield' },
  { id: 'unknown-iconic', family: 'unknown', source: 'Unknown source', name: 'Iconic Type', cls: 'style-iconic' },
  { id: 'dsflash-herbarium', family: 'dsflash', source: 'DeepSeek V4.1 Flash Max', name: 'Herbarium', cls: 's14', kind: 'dsflash' },
  { id: 'dsflash-velvet-hour', family: 'dsflash', source: 'DeepSeek V4.1 Flash Max', name: 'Velvet Hour', cls: 's16', kind: 'dsflash' },
  { id: 'dsflash-celestial', family: 'dsflash', source: 'DeepSeek V4.1 Flash Max', name: 'Celestial', cls: 's20', kind: 'dsflash' },
  { id: 'solmax-modern-oracle', family: 'solmax', source: 'GPT-6.1 Sol Max', name: 'Modern Oracle', kind: 'solmax', designIndex: 1, accent: '#f7f1e6' },
  { id: 'solmax-editorial', family: 'solmax', source: 'GPT-6.1 Sol Max', name: 'The Editorial', kind: 'solmax', designIndex: 4, accent: '#fff0df' },
  { id: 'solmax-collector', family: 'solmax', source: 'GPT-6.1 Sol Max', name: 'The Collector', kind: 'solmax', designIndex: 10, accent: '#fff0db' },
  { id: 'solmax-barely-there', family: 'solmax', source: 'GPT-6.1 Sol Max', name: 'Barely There', kind: 'solmax', designIndex: 19, accent: '#fff4e5' }
];

export const DEFAULT_STYLE = STYLES[0].id;

export function styleById(id) {
  return STYLES.find(style => style.id === id) || STYLES[0];
}

export function cardById(id) {
  return CARDS.find(card => card.index === id) || null;
}
