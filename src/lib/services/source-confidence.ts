import {
  capConfidenceForProvenance,
  unavailableConfidence,
  PROVENANCE_LABEL,
  type Confidence,
  type ConfidenceLevel,
  type Provenance,
} from "@/lib/domain/confidence";
import { extractHostname, type ScoredSearchSource } from "@/lib/services/source-scoring";

/** provenance の上限(capConfidenceForProvenance)は、公式の情報源が何件あっても外さない。 */

const MIN_VALID_SCORE = 0;

const MULTI_SOURCE_THRESHOLD = 2;

/** 同じサイトの別ページを、独立した情報源として数えない。 */
function countUniqueOfficialDomains(officialSources: ScoredSearchSource[]): number {
  const hostnames = new Set(
    officialSources
      .map((source) => extractHostname(source.candidate.url))
      .filter((hostname) => hostname !== "")
  );
  return hostnames.size;
}

function determineRawLevel(uniqueOfficialDomainCount: number): ConfidenceLevel {
  if (uniqueOfficialDomainCount >= MULTI_SOURCE_THRESHOLD) return "high";
  if (uniqueOfficialDomainCount === 1) return "medium";
  return "low";
}

function buildReasons(
  validSources: ScoredSearchSource[],
  officialSources: ScoredSearchSource[],
  uniqueOfficialDomainCount: number,
  rawLevel: ConfidenceLevel,
  cappedLevel: ConfidenceLevel,
  provenance: Provenance
): string[] {
  const reasons: string[] = [];

  if (uniqueOfficialDomainCount >= MULTI_SOURCE_THRESHOLD) {
    reasons.push(
      `独立した公式ドメインが${uniqueOfficialDomainCount}件見つかり、複数の独立ソースで裏付けられている`
    );
  } else if (uniqueOfficialDomainCount === 1) {
    reasons.push(
      officialSources.length > 1
        ? "公式ドメインの情報源はあるが同一ドメイン内のみで、独立した複数ソースでの裏付けではない"
        : "公式ドメインの情報源が1件見つかった(裏付けは単一ソースのみ)"
    );
  } else {
    reasons.push(`公式ドメインの情報源はなく、有効な情報源${validSources.length}件のみ`);
  }

  if (cappedLevel !== rawLevel) {
    reasons.push(
      `provenance「${PROVENANCE_LABEL[provenance]}」の上限によりconfidenceは${rawLevel}から${cappedLevel}に丸められた(AI推定・地図概算はmediumが上限)`
    );
  }

  return reasons;
}

export function deriveSourceConfidence(
  scoredSources: ScoredSearchSource[],
  provenance: Provenance = "ai_inferred"
): Confidence {
  if (scoredSources.length === 0) {
    return unavailableConfidence("検索結果が0件のため確認できない");
  }

  const validSources = scoredSources.filter((source) => source.score > MIN_VALID_SCORE);
  if (validSources.length === 0) {
    return unavailableConfidence("有効な情報源が見つからなかった(低品質な情報源のみ)");
  }

  const officialSources = validSources.filter((source) => source.isOfficialDomain);
  const uniqueOfficialDomainCount = countUniqueOfficialDomains(officialSources);
  const rawLevel = determineRawLevel(uniqueOfficialDomainCount);
  const cappedLevel = capConfidenceForProvenance(rawLevel, provenance);

  return {
    level: cappedLevel,
    reasons: buildReasons(
      validSources,
      officialSources,
      uniqueOfficialDomainCount,
      rawLevel,
      cappedLevel,
      provenance
    ),
    verifiedAt: null,
    expiresAt: null,
    sourceCount: validSources.length,
  };
}
