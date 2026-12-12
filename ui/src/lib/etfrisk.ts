// Funds that do not simply track an index, flagged in search and on the ETF page (blueprint §2.3): a daily 2x / 3x
// leveraged fund, an inverse (short / bear) fund, or a leveraged fund on one stock. From the fund's name only.
export type EtfRisk = 'Leveraged' | 'Inverse' | 'Single-stock'

export function etfRisk(name: string | null | undefined): EtfRisk | null {
  // short-duration bond funds ("Short Term", "Short Treasury") are not short funds
  const n = (name ?? '').replace(/\b(ultra[- ]?)?short[- ](term|treasury|duration|maturity|bond|corporate|government|municipal)\b/gi, 'near-dated')
  if (!n) return null
  const lev = /(^|[\s(])[-−]?\d(\.\d+)?\s?[xX](\b|$)|\bultra(pro)?(short)?|\bleveraged?\b|\b(1\.5|2|3)x\b/i.test(n)
  const inv = /\binverse\b|ultrashort|\bshort\b|\bbear\b|(^|[\s(])[-−]\d(\.\d+)?\s?x\b/i.test(n)
  // "Direxion Daily NVDA Bull 2X", "GraniteShares 2x Long TSLA Daily": a ticker-like word next to bull / bear / long
  const single = (lev || inv) && /\b[A-Z]{2,5}\s+([Bb]ull|[Bb]ear|[Ll]ong|[Ss]hort)\b|\b([Ll]ong|[Ss]hort)\s+[A-Z]{2,5}\b/.test(n) && !/\b(S&P\s?500|QQQ|SPY|ETF|NASDAQ|DOW|MSCI|FTSE)\b/.test(n.replace(/\bETF\b\s*$/, ''))
  if (single) return 'Single-stock'
  if (inv) return 'Inverse'
  if (lev) return 'Leveraged'
  return null
}

export const ETF_RISK_TIP: Record<EtfRisk, string> = {
  Leveraged: 'A leveraged fund: it aims for 2x or 3x the daily move, which over longer periods can differ a lot from 2x or 3x the index.',
  Inverse: 'An inverse fund: it aims to move opposite to the index each day; over longer periods the result can drift far from that.',
  'Single-stock': 'A leveraged or inverse fund on one company: very volatile, meant for short-term trading.',
}
