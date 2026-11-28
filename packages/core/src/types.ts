export type LeadChannel = "web_form" | "portal" | "call" | "referral" | "open_house";
export type LeadIntent = "buy" | "sell" | "rent" | "invest" | "unknown";

export const LEAD_CHANNELS: readonly LeadChannel[] = ["web_form", "portal", "call", "referral", "open_house"];
export const LEAD_INTENTS: readonly LeadIntent[] = ["buy", "sell", "rent", "invest", "unknown"];

/** A lead after normalization, independent of the channel it arrived on. */
export interface NormalizedLead {
  channel: LeadChannel;
  intent: LeadIntent;
  firstName: string;
  lastName: string;
  name: string;
  email?: string;
  phone?: string;
  postalCode?: string;
  message?: string;
  /** Human label for the origin, for example "Sample Homes portal". */
  source: string;
  /** Id from the origin system (call id, email message id). Used for idempotency. */
  sourceId?: string;
  /** ISO timestamp when the lead reached us. This is when the response clock starts. */
  receivedAt: string;
}

export interface Agent {
  id: string;
  name: string;
  team: string;
  /** HighLevel user id in the demo location. Optional so the demo runs before users exist. */
  userId?: string | null;
  active: boolean;
}

export interface RoutingRule {
  id: string;
  name: string;
  team: string;
  /** Lower wins. */
  sortOrder: number;
  active?: boolean;
  /** Blank or missing criteria match anything. */
  channels?: LeadChannel[];
  intents?: LeadIntent[];
  zipPrefixes?: string[];
}

export interface SpeedSettings {
  /** Minutes without a human response before a lead is escalated. */
  escalationMinutes: number;
  /** A response within this many minutes counts as answered fast. */
  fastResponseMinutes: number;
  routingEnabled: boolean;
  escalationEnabled: boolean;
}

export const DEFAULT_SETTINGS: SpeedSettings = {
  escalationMinutes: 10,
  fastResponseMinutes: 5,
  routingEnabled: true,
  escalationEnabled: true,
};

/** State tags written on the HighLevel contact. */
export const TAGS = {
  waiting: "st-waiting",
  answered: "st-answered",
  escalated: "st-escalated",
  unassigned: "st-unassigned",
  repeat: "st-repeat-inquiry",
} as const;
