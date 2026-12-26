import type { FacilityRecommendation, NamedFacility } from "@/lib/domain/facility-recommendation";

const UNVERIFIED_CONNECTION_REASON = "改札と出口のつながりを確認できていません";

function normalizeFacilityName(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, "").replace(/改札口$/, "改札").toLowerCase();
}

/** 表記ゆれ(全角半角・空白・「改札口」と「改札」)だけを同じ施設とみなす。 */
export function isSameFacilityName(a: string, b: string): boolean {
  return normalizeFacilityName(a) === normalizeFacilityName(b);
}

/**
 * 別々の情報源から得た改札と出口を組にする。
 * どちらの名前も残し、つながりが未確認だと分かる印を付けて出口の信頼度を下げる。
 */
export function unverifiedPair(
  gate: NamedFacility,
  exit: NamedFacility,
  reason: string
): FacilityRecommendation {
  return {
    state: "confirmed",
    pair: {
      gate,
      exit: {
        ...exit,
        confidence: {
          ...exit.confidence,
          level: exit.confidence.level === "unavailable" ? "unavailable" : "low",
          reasons: [...exit.confidence.reasons, UNVERIFIED_CONNECTION_REASON],
        },
      },
      reason,
      connectionUnverified: true,
    },
  };
}

/**
 * 片方の検索が答えた接続先の名前(connectedName)を、もう片方(expectedName)と照合して組にする。
 * 別の名前なら、つながらないと分かっているので null を返す。
 */
export function pairByConnectedName(input: {
  gate: NamedFacility;
  exit: NamedFacility;
  expectedName: string;
  connectedName: string | null;
  reason: string;
}): FacilityRecommendation | null {
  const { gate, exit, expectedName, connectedName, reason } = input;
  if (!connectedName) return unverifiedPair(gate, exit, reason);
  if (!isSameFacilityName(expectedName, connectedName)) return null;
  return { state: "confirmed", pair: { gate, exit, reason } };
}
