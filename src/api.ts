import quran from './data/quran.json'
import type { Ayah, Surah, SurahDetail } from './types'

function normalizeWord(s: string): string {
  return s
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[ٱإأآا]/g, 'ا')
    .toLowerCase()
}

function stripBasmala(text: string): string {
  const words = text.split(/\s+/)
  if (words.length < 5) return text
  const n0 = normalizeWord(words[0] || '')
  const n1 = normalizeWord(words[1] || '')
  const n2 = normalizeWord(words[2] || '')
  const n3 = normalizeWord(words[3] || '')
  if (
    n0.startsWith('بسم') &&
    n1.includes('لله') &&
    n2.includes('الرحمن') &&
    n3.includes('الرحيم')
  ) {
    return words.slice(4).join(' ')
  }
  return text
}

const bundledSurahs: Surah[] = quran.data.surahs.map((surah) => ({
  ...surah,
  numberOfAyahs: surah.ayahs.length,
}))

export async function fetchSurahList(): Promise<Surah[]> {
  return bundledSurahs
}

export async function fetchSurah(number: number): Promise<SurahDetail> {
  const textEdition = bundledSurahs.find((surah) => surah.number === number)
  if (!textEdition) throw new Error(`Surah ${number} was not found in the bundled Quran`)

  const ayahs: Ayah[] = textEdition.ayahs.map((ayah, index) => {
    let text = ayah.text
    if (index === 0 && number !== 1 && number !== 9) {
      text = stripBasmala(text)
    }
    return {
      number: ayah.number,
      numberInSurah: ayah.numberInSurah,
      text,
      audio: ayah.audio,
    }
  })

  return {
    number: textEdition.number,
    name: textEdition.name,
    englishName: textEdition.englishName,
    numberOfAyahs: textEdition.numberOfAyahs,
    ayahs,
  }
}
