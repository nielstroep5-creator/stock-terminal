/** The glossary behind every metric label (blueprint §4.6, VISUAL_SYSTEM §6): a plain definition and the formula.
 *  No industry medians or averages (Niels, 2026-12-12). Wording is descriptive, never advice. */
export type GlossaryTerm = {
  label: string
  def: string
  formula?: string
  note?: string
}

export const GLOSSARY: Record<string, GlossaryTerm> = {
  market_cap: { label: 'Market cap', def: 'What the stock market values the whole company at.', formula: 'Share price × shares outstanding' },
  enterprise_value: { label: 'Enterprise value', def: 'The price to buy the whole business including its debt, minus the cash you would get with it.', formula: 'Market cap + debt − cash and short-term investments' },
  pe: { label: 'P/E (TTM)', def: 'How many years of the last 12 months’ profit the share price pays for.', formula: 'Share price / diluted earnings per share (last 12 months)' },
  fwd_pe: { label: 'Forward P/E', def: 'The price against the profit analysts expect for the next fiscal year.', formula: 'Share price / expected EPS next fiscal year', note: 'Analyst estimates have a wide error range.' },
  peg: { label: 'PEG ratio', def: 'The P/E adjusted for expected growth: around 1 means the multiple is in line with the growth.', formula: 'Forward P/E / expected yearly EPS growth (%)', note: 'Built on analyst growth estimates.' },
  ps: { label: 'P/S (TTM)', def: 'The price against a year of sales. Useful when profits are small or negative.', formula: 'Market cap / revenue (last 12 months)' },
  pfcf: { label: 'P/FCF (TTM)', def: 'The price against the free cash the business produced in a year.', formula: 'Market cap / free cash flow (last 12 months)' },
  pocf: { label: 'P/OCF (TTM)', def: 'The price against the cash from operations, before spending on equipment.', formula: 'Market cap / operating cash flow (last 12 months)' },
  ev_ebitda: { label: 'EV/EBITDA', def: 'The whole business’s price against its operating earnings before depreciation; compares companies with different debt.', formula: '(Market cap + debt − cash) / EBITDA (last 12 months)' },
  pb: { label: 'P/B', def: 'The price against the accounting value of what shareholders own.', formula: 'Market cap / shareholders’ equity' },
  ptbv: { label: 'P/TBV', def: 'The price against book value without goodwill and other intangibles; common for banks.', formula: 'Share price / tangible book value per share' },
  p_ffo: { label: 'P/FFO (TTM)', def: 'For REITs: the price against funds from operations, which adds back the real-estate depreciation that depresses net income.', formula: 'Share price / FFO per share (last 12 months)' },
  ffo_ps: { label: 'FFO / share (TTM)', def: 'Funds from operations per share: a REIT’s cash earnings measure.', formula: '(Net income + real-estate depreciation − gains on property sales) / shares' },
  revenue: { label: 'Revenue (TTM)', def: 'Everything the company sold in the last 12 months.', formula: 'Sum of the last 4 quarters’ revenue' },
  net_income: { label: 'Net income (TTM)', def: 'Profit left for shareholders after all costs, interest and tax.', formula: 'Sum of the last 4 quarters’ net income' },
  eps: { label: 'EPS (TTM)', def: 'Net income per share, counting shares that options and convertibles could add.', formula: 'Net income / diluted shares (last 12 months)' },
  fcf: { label: 'Free cash flow (TTM)', def: 'Cash from operations minus what was spent on property and equipment. Money from selling equipment is not counted back, so it can be lower than the company’s own figure.', formula: 'Operating cash flow − capital expenditures' },
  gross_margin: { label: 'Gross margin', def: 'The share of revenue left after the direct cost of what was sold.', formula: '(Revenue − cost of revenue) / revenue' },
  operating_margin: { label: 'Operating margin', def: 'The share of revenue left after all operating costs, before interest and tax.', formula: 'Operating income / revenue' },
  roic: { label: 'ROIC', def: 'How much after-tax operating profit the business earns on the money invested in it.', formula: 'Operating income × (1 − tax rate) / average (debt + equity)' },
  roe: { label: 'ROE', def: 'Profit as a share of what shareholders own.', formula: 'Net income / average shareholders’ equity' },
  roe_rotce: { label: 'ROE / ROTCE', def: 'Profit on shareholders’ equity, and on equity without goodwill and intangibles.', formula: 'Net income / average equity · Net income / average tangible common equity' },
  efficiency: { label: 'Efficiency ratio', def: 'A bank’s costs per dollar of revenue. Lower means a leaner bank.', formula: 'Non-interest expense / (net interest income + non-interest income)' },
  nii: { label: 'Net interest income (TTM)', def: 'What a bank earns on loans and securities minus what it pays on deposits and debt.', formula: 'Interest income − interest expense (last 12 months)' },
  deposits: { label: 'Deposits', def: 'Customer money held by the bank: its main, cheapest funding.', formula: 'Balance sheet, latest quarter' },
  loans_deposits: { label: 'Loans / deposits', def: 'How much of its deposits a bank has lent out.', formula: 'Loans / deposits' },
  premiums: { label: 'Premiums earned (TTM)', def: 'Insurance premiums for the cover already provided in the last 12 months.', formula: 'Sum of the last 4 quarters' },
  invest_income: { label: 'Investment income (TTM)', def: 'What an insurer earns on the money it holds before claims are paid.', formula: 'Sum of the last 4 quarters' },
  loss_ratio: { label: 'Loss ratio', def: 'Claims and losses as a share of premiums earned. Lower is better.', formula: 'Claims and losses / premiums earned' },
  bvps: { label: 'Book value per share', def: 'Shareholders’ equity per share.', formula: 'Shareholders’ equity / shares outstanding' },
  rev_growth: { label: 'Revenue growth (TTM)', def: 'Revenue of the last 12 months against the 12 months before.', formula: 'Revenue TTM / revenue TTM a year earlier − 1' },
  eps_growth: { label: 'EPS growth (TTM)', def: 'Diluted EPS of the last 12 months against the 12 months before.', formula: 'EPS TTM / EPS TTM a year earlier − 1' },
  eps_growth_est: { label: 'EPS growth (est.)', def: 'The EPS growth analysts expect for the next fiscal year.', formula: 'Expected EPS next year / EPS this year − 1', note: 'Analyst estimates have a wide error range.' },
  premium_growth: { label: 'Premium growth (TTM)', def: 'Premiums earned in the last 12 months against the 12 months before.', formula: 'Premiums TTM / premiums TTM a year earlier − 1' },
  net_cash: { label: 'Net cash / net debt', def: 'Cash and short-term investments minus all debt. The Screener and Compare call it Net cash (debt), with net debt as a negative number.', formula: 'Cash + short-term investments − total debt' },
  div_yield: { label: 'Dividend yield (fwd)', def: 'The yearly dividend as a share of the price, using the latest regular dividend.', formula: 'Latest regular dividend × payments a year / share price' },
  beta: { label: 'Beta', def: 'How much the stock has moved with the market: 1 moves like the S&P 500, 2 twice as much, 0.5 half.', formula: 'From Yahoo Finance: 5 years of monthly returns against the S&P 500' },
  range52: { label: '52-week range', def: 'The lowest and highest close of the last 52 weeks, today included.', formula: 'Min and max daily close over 52 weeks' },
}
