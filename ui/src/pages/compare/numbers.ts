// What the number search knows beyond the labels: a one-line explanation of a number, the everyday words people
// type for it ("sales" = revenue), and the numbers people chart most (shown first when nothing is typed).
import type { Field, FieldGroup } from './state'

/** One line per number, plain words. Keys as in /api/fields (item:, metric:, val:, est:). */
export const ABOUT: Record<string, string> = {
  'item:revenue': 'Everything the company sold in the period (sales, turnover)',
  'item:cost_of_revenue': 'What making or buying the things it sold cost',
  'item:gross_profit': 'Revenue minus the cost of what was sold',
  'item:rnd': 'Research & development spending',
  'item:sga': 'Selling, general and administrative costs',
  'item:operating_expenses': 'Running costs besides the cost of what was sold',
  'item:operating_income': 'Profit from the business itself, before interest and tax (EBIT)',
  'item:pretax_income': 'Profit before income tax',
  'item:income_tax': 'Income tax charged in the period',
  'item:net_income': 'The bottom line: profit after every cost, interest and tax (earnings)',
  'item:net_income_common': 'Net income that belongs to the common shareholders',
  'item:shares_basic': 'Average number of shares in the period',
  'item:shares_diluted': 'Average shares incl. options and convertibles: the count EPS uses',
  'item:eps_basic': 'Net income per average share',
  'item:eps_diluted': 'Earnings per share, counting options and convertibles (the usual EPS)',
  'item:dps': 'Dividends declared per share',
  'item:ebitda': 'Operating income plus depreciation and amortization',
  'item:ffo': 'Funds from operations: the REIT version of earnings',
  'item:cash_and_sti': 'Cash plus investments that can be sold quickly',
  'item:inventory': 'Goods waiting to be sold',
  'item:total_assets': 'Everything the company owns',
  'item:total_debt': 'All borrowed money, short and long term',
  'item:total_liabilities': 'Everything the company owes',
  'item:total_equity': "Assets minus liabilities: the shareholders' part (book value)",
  'item:shares_outstanding': 'Shares at the end of the period',
  'item:d_and_a': 'Depreciation & amortization: the yearly cost of past investments',
  'item:sbc': 'Pay in shares instead of cash',
  'item:operating_cf': 'Cash the business itself brought in',
  'item:capex': 'Capital expenditures: money spent on buildings, machines, data centres',
  'item:fcf': 'Free cash flow: operating cash flow minus capex',
  'item:acquisitions': 'Money spent buying other companies',
  'item:dividends_paid': 'Cash paid out as dividends',
  'item:buybacks': 'Cash spent buying back its own shares',
  'item:net_interest_income': 'Banks: interest earned minus interest paid',
  'item:premiums_earned': 'Insurers: premiums for the cover given in the period',
  'item:deposits': 'Banks: money customers keep at the bank',
  'item:loans': 'Banks: loans to customers',
  'metric:revenue_yoy': 'Revenue against the same period a year earlier',
  'metric:gross_profit_yoy': 'Gross profit against a year earlier',
  'metric:operating_income_yoy': 'Operating income against a year earlier',
  'metric:ebitda_yoy': 'EBITDA against a year earlier',
  'metric:net_income_yoy': 'Net income against a year earlier',
  'metric:eps_diluted_yoy': 'EPS against a year earlier',
  'metric:operating_cf_yoy': 'Operating cash flow against a year earlier',
  'metric:fcf_yoy': 'Free cash flow against a year earlier',
  'metric:dps_yoy': 'Dividend per share against a year earlier',
  'metric:shares_diluted_yoy': 'Share count against a year earlier: below zero = buybacks shrink it',
  'metric:revenue_cagr_3y': 'Average yearly revenue growth over 3 years',
  'metric:revenue_cagr_5y': 'Average yearly revenue growth over 5 years',
  'metric:revenue_cagr_10y': 'Average yearly revenue growth over 10 years',
  'metric:eps_diluted_cagr_5y': 'Average yearly EPS growth over 5 years',
  'metric:fcf_cagr_5y': 'Average yearly free cash flow growth over 5 years',
  'metric:dps_cagr_5y': 'Average yearly dividend growth over 5 years',
  'metric:gross_margin': 'Gross profit as a share of revenue',
  'metric:operating_margin': 'Operating income as a share of revenue',
  'metric:ebitda_margin': 'EBITDA as a share of revenue',
  'metric:net_margin': 'Net income as a share of revenue',
  'metric:fcf_margin': 'Free cash flow as a share of revenue',
  'metric:rnd_to_revenue': 'Research & development as a share of revenue',
  'metric:sbc_to_revenue': 'Pay in shares as a share of revenue',
  'metric:capex_to_revenue': 'Capital spending as a share of revenue',
  'metric:effective_tax_rate': 'Income tax as a share of pretax income',
  'metric:roe': 'Net income on shareholders’ equity',
  'metric:roa': 'Net income on everything the company owns',
  'metric:roic': 'Operating profit after tax on the money invested in the business',
  'metric:net_cash': 'Cash and investments minus debt (below zero = net debt)',
  'metric:debt_to_equity': 'Debt for each dollar of equity',
  'metric:current_ratio': 'Short-term assets against short-term debts',
  'metric:fcf_per_share': 'Free cash flow per diluted share',
  'metric:revenue_per_share': 'Revenue per diluted share',
  'metric:book_value_per_share': 'Equity per share',
  'metric:capital_returned': 'Buybacks plus dividends paid',
  'metric:capital_returned_to_fcf': 'Buybacks plus dividends as a share of free cash flow',
  'metric:payout_ratio': 'Dividends as a share of net income',
  'metric:efficiency_ratio': 'Banks: costs as a share of revenue (lower is better)',
  'metric:rotce': 'Banks: net income on tangible equity',
  'val:pe_ttm': 'Price / earnings: the share price against 12 months of EPS',
  'val:ps_ttm': 'Price / sales: market value against 12 months of revenue',
  'val:pfcf_ttm': 'Price / free cash flow',
  'val:pocf_ttm': 'Price / operating cash flow: market value against 12 months of cash from operations',
  'val:ev_ebitda_ttm': 'Enterprise value (incl. debt) against 12 months of EBITDA',
  'val:ev_sales_ttm': 'Enterprise value (incl. debt) against 12 months of revenue',
  'val:pb': 'Price / book: market value against equity',
  'val:earnings_yield': 'Earnings per share / price: the P/E turned upside down',
  'val:fcf_yield': 'Free cash flow / market value',
  'val:dividend_yield': 'Dividends of the past 12 months / price',
  'val:market_cap': 'Share price times the number of shares',
  'val:enterprise_value': 'Market cap plus debt minus cash',
  'val:p_ffo_ttm': 'REITs: price against 12 months of FFO per share',
  'est:forward_pe': 'Price against the EPS analysts expect for the coming year',
  'est:target_upside': "How far the analysts' average price target is above the price",
  'est:rev_growth_next': 'Revenue growth analysts expect for the next fiscal year',
  'est:eps_growth_next': 'EPS growth analysts expect for the next fiscal year',
  'est:peg': 'Forward P/E divided by expected growth',
  'est:rating_mean': 'Average analyst rating: 1 = strong buy, 5 = strong sell',
}

/** Words people type that are not in the label. */
const WORDS: Record<string, string> = {
  'item:revenue': 'sales turnover top line income',
  'item:gross_profit': 'profit',
  'item:operating_income': 'profit ebit operating profit',
  'item:net_income': 'profit earnings bottom line',
  'item:eps_diluted': 'earnings per share',
  'item:eps_basic': 'earnings per share',
  'item:dps': 'dividend per share',
  'item:capex': 'capex capital expenditure investment spending',
  'item:fcf': 'fcf',
  'item:buybacks': 'buybacks buyback repurchase',
  'item:sbc': 'sbc stock comp share based',
  'item:rnd': 'r&d rnd research',
  'item:total_debt': 'debt borrowings leverage',
  'item:shares_outstanding': 'share count float',
  'item:shares_diluted': 'share count',
  'item:cash_and_sti': 'cash',
  'item:total_equity': 'book value',
  'metric:revenue_yoy': 'sales growth top line yoy',
  'metric:net_income_yoy': 'earnings growth profit growth',
  'metric:eps_diluted_yoy': 'earnings growth',
  'metric:fcf_yoy': 'fcf growth',
  'metric:shares_diluted_yoy': 'buybacks dilution share count',
  'metric:net_margin': 'profit margin',
  'metric:operating_margin': 'ebit margin profit margin',
  'metric:payout_ratio': 'payout',
  'metric:capital_returned': 'shareholder yield',
  'metric:capex_to_revenue': 'intensity',
  'metric:roic': 'returns',
  'metric:roe': 'returns',
  'val:pe_ttm': 'pe price earnings valuation multiple',
  'val:ps_ttm': 'ps price sales price to sales valuation multiple',
  'val:pfcf_ttm': 'pfcf price fcf multiple',
  'val:pocf_ttm': 'pocf price ocf operating cash flow multiple',
  'val:ev_ebitda_ttm': 'ev ebitda multiple',
  'val:ev_sales_ttm': 'ev sales multiple',
  'val:pb': 'pb price book',
  'val:market_cap': 'size value',
  'est:forward_pe': 'pe forward earnings',
}

/** The numbers people chart most, shown first while nothing is typed. */
export const POPULAR = ['item:revenue', 'metric:revenue_yoy', 'item:net_income', 'item:eps_diluted', 'item:fcf', 'metric:gross_margin', 'metric:operating_margin', 'metric:roic', 'val:pe_ttm', 'val:dividend_yield']

export type Hit = Field & { group: string }

const norm = (s: string) => s.toLowerCase().replace(/[()]/g, ' ')
const words = (s: string) => norm(s).split(/[\s/&,+-]+/).filter(Boolean)

/** The numbers that match what was typed, best first. Every typed word must start a word of the label, the
    group or the everyday words ("pe" finds P/E but not "Operating"); the label's own words count most, a match
    on the start of the label most of all. Nothing typed: the popular numbers, then all of them by group. */
export function matchNumbers(groups: FieldGroup[], q: string): Hit[] {
  const all = groups.flatMap((g) => g.fields.map((f) => ({ ...f, group: g.group })))
  const typed = words(q.replace(/\//g, ''))
  if (!typed.length) {
    const pop = POPULAR.map((k) => all.find((f) => f.key === k)).filter((f): f is Hit => !!f).map((f) => ({ ...f, group: 'Popular' }))
    return [...pop, ...all]
  }
  const scored: [Hit, number][] = []
  for (const f of all) {
    const label = words(f.label)
    const compact = norm(f.label).replace(/[^a-z0-9]/g, '')     // "P/E" -> "pe", "EV/EBITDA" -> "evebitda"
    const extra = words(WORDS[f.key] ?? '')
    const grp = words(f.group)
    let score = 0
    let ok = true
    for (const w of typed) {
      if (extra.includes(w)) score += 6       // the everyday word itself: "sales" = Revenue
      else if (label.some((x) => x.startsWith(w)) || compact.startsWith(w)) score += 3
      else if (extra.some((x) => x.startsWith(w))) score += 2
      else if (grp.some((x) => x.startsWith(w))) score += 1
      else { ok = false; break }
    }
    if (!ok) continue
    if (compact.startsWith(typed.join(''))) score += 2      // the label starts with what was typed
    if (label.length <= typed.length + 1) score += 1          // a short label that is almost exactly the words
    if (POPULAR.includes(f.key)) score += 1
    scored.push([f, score])
  }
  return scored.sort((a, b) => b[1] - a[1]).map(([f]) => f)
}
