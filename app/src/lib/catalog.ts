/** Declared data catalog: the ONLY series the agent may monitor. Mirrors data_catalog.yaml in the spec. */
export const CATALOG = {
  SOFR_2Y: { description: "SOFR 2y par swap rate", units: "%", frequency: "daily", source: "seeded/replay" },
  SOFR_10Y: { description: "SOFR 10y par swap rate", units: "%", frequency: "daily", source: "seeded/replay" },
  SOFR_2S10S: { description: "SOFR 10y minus 2y par swap spread", units: "bp", frequency: "daily", source: "derived" },
  UST_10Y_AUCTION_TAIL: { description: "10y Treasury auction tail vs WI (positive = tail, negative = stop-through)", units: "bp", frequency: "event", source: "seeded/replay" },
  REFUNDING_SIZE: { description: "Quarterly refunding size", units: "USD bn", frequency: "event", source: "seeded/replay" },
  UST2Y_MINUS_FF: { description: "2y Treasury minus effective fed funds (cuts priced)", units: "bp", frequency: "daily", source: "seeded/replay" },
  FF_IMPLIED_CUTS_12M: { description: "Fed funds futures implied cuts over 12m", units: "bp", frequency: "daily", source: "seeded/replay" },
  CORE_CPI_MOM: { description: "Core CPI m/m", units: "%", frequency: "monthly", source: "seeded/replay" },
  INITIAL_CLAIMS: { description: "Initial jobless claims", units: "k", frequency: "weekly", source: "seeded/replay" },
} as const;

export type CatalogKey = keyof typeof CATALOG;
export const CATALOG_KEYS = Object.keys(CATALOG) as [CatalogKey, ...CatalogKey[]];
