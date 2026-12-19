/*
Full pattern:

'(?:[sdmt]|ll|ve|re)| ?@?(?:(?:\p{Lu}\p{M}*)+(?=\p{Lu}\p{M}*\p{Ll})|\p{Lu}?\p{M}*(?:\p{Ll}\p{M}*)+|(?:\p{Lu}\p{M}*)+|[\p{L}\p{M}]+)|\p{N}| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+

Sections, in order:

'(?:[sdmt]|ll|ve|re)
  English contractions: 's, 't, 're, 've, 'm, 'll, 'd. Keeps the apostrophe form together.

 ?@?(?:(?:\p{Lu}\p{M}*)+(?=\p{Lu}\p{M}*\p{Ll})|\p{Lu}?\p{M}*(?:\p{Ll}\p{M}*)+|(?:\p{Lu}\p{M}*)+|[\p{L}\p{M}]+)
  One optional leading space, then a letter chunk with the combining marks that belong to its letters.
  Taking marks along keeps scripts such as Devanagari and Tamil whole, instead of splitting every vowel sign
  into a punctuation chunk. The optional space lets a token carry the space before a word, which BPE
  vocabularies often do. The optional @ keeps a leading marker with the word that follows, so Objective-C
  directives such as @end and @implementation count as one piece instead of a symbol plus a word.
  Its inner alternatives are:

  (?:\p{Lu}\p{M}*)+(?=\p{Lu}\p{M}*\p{Ll})
    An uppercase acronym before the last capital of that acronym. For example HTTPServer splits as HTTP + Server.
    The lookahead leaves the final capital for the next chunk.

  \p{Lu}?\p{M}*(?:\p{Ll}\p{M}*)+
    An optional capital followed by lowercase letters. For example openCode splits as open + Code.

  (?:\p{Lu}\p{M}*)+
    An all-uppercase run not followed by a lowercase letter. It stops at a caseless script, so ABC日本語
    splits as ABC + 日本語 instead of merging into one chunk.

  [\p{L}\p{M}]+
    Fallback for scripts without case, for example CJK text.

 \p{N}
  One digit at a time. This matches digit-splitting tokenizers better than grouping a whole number run.

 ?[^\s\p{L}\p{N}]+
  One optional leading space, then a run of punctuation, symbols or marks, for example )); or  =.
  Keeping the run together avoids over-splitting code. Marks are included so a variation selector stays with
  its symbol, as in ❤️.

 \s+(?!\S)
  Whitespace that is not followed by a non-space character. This covers trailing whitespace and the inner part
  of indentation.

 \s+
  Any remaining whitespace, including single spaces not consumed above and newlines.
*/
const tokenPattern = /'(?:[sdmt]|ll|ve|re)| ?@?(?:(?:\p{Lu}\p{M}*)+(?=\p{Lu}\p{M}*\p{Ll})|\p{Lu}?\p{M}*(?:\p{Ll}\p{M}*)+|(?:\p{Lu}\p{M}*)+|[\p{L}\p{M}]+)|\p{N}| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu;

// Fraction of a token that one character costs, indexed by its UTF-8 byte width. The values come from the
// local tokenizer runs: ASCII text packs about 7 characters into a token, 2-byte scripts about 3, 3-byte
// scripts about 2, and a 4-byte character takes 2 tokens.
export const CHARACTER_COST = [0, 1 / 7, 1 / 3, 1 / 2, 2];
// Chinese, Japanese and Korean characters pack less text per token than other 3-byte scripts: the local
// tokenizer runs take about 0.7 tokens per Han, kana or Hangul character. Devanagari, Tamil and Thai get
// their own costs because their BPE coverage differs sharply; other 3-byte scripts keep the 0.5 width cost.
export const CJK_COST = 0.7;
export const DEVANAGARI_COST = 0.46;
export const TAMIL_COST = 0.42;
export const THAI_COST = 0.34;
// Latin-1 and Latin Extended-A tokens scale as a whole, because one diacritic breaks BPE merges for the
// surrounding ASCII letters too. Vietnamese Latin Extended Additional tokens use a milder whole-token scale.
export const LATIN_EXT_SCALE = 1.2;
export const LATIN_WHOLE_SCALE = 1.6;
export const LATIN_ADDITIONAL_WHOLE_SCALE = 1.2;
// Hebrew words take more tokens per character than the width alone suggests. Long lowercase words also take
// a little more than short ones, which helps languages with long words without moving English much.
export const HEBREW_SCALE = 1.45;
export const LETTER_LIMIT = 6;
export const LETTER_PENALTY = 0.05;
const cjkPattern = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u;
// Half-width of the uncertainty band, as a fraction of the count, keyed by corpus category. Each value is
// the 90th percentile of |actual - count| / count across the category's sampled lines and distinct local
// tokenizer runs; total is the default.
export const TOKEN_UNCERTAINTY = {
	total: 0.323,
	code: 0.323,
	lang: 0.333,
	ar: 0.205,
	bn: 0.495,
	de: 0.231,
	emoji: 0.298,
	en: 0.101,
	es: 0.207,
	fa: 0.212,
	fr: 0.176,
	he: 0.524,
	hi: 0.512,
	id: 0.333,
	it: 0.153,
	ja: 0.286,
	ko: 0.204,
	nl: 0.269,
	noise: 0.432,
	pl: 0.364,
	pt: 0.171,
	roleplay: 0.101,
	ru: 0.5,
	ta: 0.684,
	th: 0.613,
	tr: 0.308,
	uk: 0.182,
	vi: 0.194,
	zh: 0.265,
	batch: 0.192,
	c: 0.525,
	cmake: 0.215,
	config: 0.216,
	cpp: 0.586,
	csharp: 0.455,
	css: 0.344,
	cuda: 0.365,
	gbnf: 0.3,
	glsl: 0.415,
	html: 0.392,
	javascript: 0.294,
	jinja: 0.256,
	json: 0.227,
	kotlin: 0.474,
	makefile: 0.196,
	markdown: 0.129,
	metal: 0.195,
	nix: 0.333,
	objectivec: 0.285,
	opencl: 0.588,
	powershell: 0.161,
	python: 0.333,
	shell: 0.165,
	svelte: 0.192,
	svg: 0.314,
	swift: 0.192,
	toml: 0.144,
	typescript: 0.19,
	wgsl: 0.321,
	xml: 0.151,
};
export const NOT_DISPLAYABLE = "";

export const MODEL_MULTIPLIERS = {
	deepseek: 0.9929,
	devstral: 1.0069,
	glm: 0.9925,
	llama: 0.9862,
	qwen: 1.01,
	gemma: 1.0174,
	"gpt-oss": 0.9511,
};

export function matchModelProfile(model) {
	if (!model) return null;
	const normalized = String(model).toLowerCase();
	const entries = Object.entries(MODEL_MULTIPLIERS).sort((left, right) => right[0].length - left[0].length);
	for (const [keyword, multiplier] of entries) {
		if (normalized.includes(keyword)) return { keyword, multiplier };
	}
	return null;
}

export function modelMultiplier(model) {
	return matchModelProfile(model)?.multiplier ?? 1;
}

export { cjkPattern, tokenPattern };

function characterWidth(character) {
	const codePoint = character.codePointAt(0);
	return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
}

function scriptOf(character) {
	const codePoint = character.codePointAt(0);
	if (codePoint < 0xa0) return "other";
	if ((codePoint >= 0x00c0 && codePoint <= 0x024f && codePoint !== 0x00d7 && codePoint !== 0x00f7) || codePoint === 0x00aa || codePoint === 0x00b5 || codePoint === 0x00ba) return "latinExt";
	if (codePoint >= 0x1e00 && codePoint <= 0x1eff) return "latinAdditional";
	if (codePoint >= 0x0590 && codePoint <= 0x05ff) return "hebrew";
	if (codePoint >= 0x0400 && codePoint <= 0x052f) return "cyrillic";
	if (codePoint >= 0x0900 && codePoint <= 0x097f) return "devanagari";
	if (codePoint >= 0x0b80 && codePoint <= 0x0bff) return "tamil";
	if (codePoint >= 0x0e00 && codePoint <= 0x0e7f) return "thai";
	if (cjkPattern.test(character)) return "cjk";
	return "other";
}

function characterCost(character, script, wholeLatin) {
	if (script === "cjk") return CJK_COST;
	const cost = CHARACTER_COST[characterWidth(character)];
	if (script === "latinExt" || script === "latinAdditional") return wholeLatin ? cost : cost * LATIN_EXT_SCALE;
	if (script === "hebrew") return cost * HEBREW_SCALE;
	if (script === "devanagari") return DEVANAGARI_COST;
	if (script === "tamil") return TAMIL_COST;
	if (script === "thai") return THAI_COST;
	return cost;
}

function measureToken(token, pieces) {
	const letterToken = /^ ?[\p{L}\p{M}]/u.test(token);
	let penalizable = letterToken && token === token.toLowerCase();
	const hasBaseLatin = /[\u00aa\u00b5\u00ba\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f]/u.test(token);
	const hasAdditionalLatin = /[\u1e00-\u1eff]/u.test(token);
	const baseWhole = hasBaseLatin && !hasAdditionalLatin;
	const additionalWhole = hasAdditionalLatin;
	const tokenScale = baseWhole ? LATIN_WHOLE_SCALE : additionalWhole ? LATIN_ADDITIONAL_WHOLE_SCALE : 1;
	const wholeLatin = baseWhole || additionalWhole;
	let letters = 0;
	let standalone = false;
	let weight = 0;
	let chunk = "";
	let cost = 0;
	const flush = () => {
		if (!chunk) return;
		const count = Math.max(1, Math.round(cost));
		weight += count;
		if (pieces) {
			for (let index = count - 1; index > 0; index--) pieces.push(NOT_DISPLAYABLE);
			pieces.push(chunk);
		}
		chunk = "";
		cost = 0;
	};
	for (const character of token) {
		if (character !== " ") letters += 1;
		const script = scriptOf(character);
		if (script === "thai" || script === "cjk" || script === "cyrillic") penalizable = false;
		const costOfCharacter = characterCost(character, script, wholeLatin) * tokenScale;
		if (costOfCharacter >= 1) {
			flush();
			chunk = character;
			cost = costOfCharacter;
			standalone = true;
			continue;
		}
		if (standalone) {
			flush();
			standalone = false;
		}
		chunk += character;
		cost += costOfCharacter;
	}
	if (penalizable && letters > LETTER_LIMIT) cost += (letters - LETTER_LIMIT) * LETTER_PENALTY;
	flush();
	return weight;
}

function* matchedTokens(text, pattern) {
	if (!pattern.global) throw new TypeError("pattern must have the g flag");
	const regex = new RegExp(pattern.source, pattern.flags);
	for (const match of text.matchAll(regex)) yield match[0];
}

// Counts one regex pretoken. Call approximateTokenCount with whole text; passing a sentence here measures it
// as a single chunk.
export function approximateTokenWeight(token) {
	return measureToken(token);
}

export function approximateTokens(text, pattern = tokenPattern) {
	const pieces = [];
	for (const token of matchedTokens(text, pattern)) measureToken(token, pieces);
	return pieces;
}

export function approximateTokenCount(text, category = "en", pattern = tokenPattern, model = "") {
	if (typeof category !== "string") throw new TypeError("category must be a string; pass a custom pattern as the third parameter");
	const factor = TOKEN_UNCERTAINTY[category] ?? TOKEN_UNCERTAINTY.total;
	let rawCount = 0;
	for (const token of matchedTokens(text, pattern)) rawCount += measureToken(token);
	const count = Math.round(rawCount * modelMultiplier(model));
	const uncertainty = Math.round(count * factor);
	return { count, uncertainty, minimum: Math.max(0, count - uncertainty), maximum: count + uncertainty };
}
