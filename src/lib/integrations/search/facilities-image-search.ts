/**
 * 公式サイトは bot 対策で画像を直接取得できないことがあるため、複数の候補を試す。
 * 遅延と費用を抑えるため、試す数には上限がある。
 */

import { serperImageSearch, type SerperImageResult } from "./serper-image-search-client";
import { fetchImageAsInlineData, type FetchedImage } from "./station-image-fetch";

const MAX_CANDIDATES_TO_TRY = 5;

/** 同名の別駅や古い構内図が混ざらないよう、事業者名で絞る。 */
function buildQuery(stationName: string, operator: string): string {
  return operator ? `${stationName} ${operator} 構内図` : `${stationName} 構内図`;
}

/** 駅弁や記事の画像が先頭に来ることがあるため、駅名を含む候補を優先する。 */
function prioritizeByTitleMatch(
  candidates: SerperImageResult[],
  stationName: string
): SerperImageResult[] {
  const matched = candidates.filter((c) => c.title.includes(stationName));
  const rest = candidates.filter((c) => !c.title.includes(stationName));
  return [...matched, ...rest];
}

export async function findStationFloorMapImage(
  serperApiKey: string,
  stationName: string,
  operator: string
): Promise<FetchedImage | null> {
  const candidates = await serperImageSearch(serperApiKey, buildQuery(stationName, operator));
  if (candidates.length === 0) return null;

  const prioritized = prioritizeByTitleMatch(candidates, stationName);

  for (const candidate of prioritized.slice(0, MAX_CANDIDATES_TO_TRY)) {
    const fetched = await fetchImageAsInlineData(candidate.imageUrl);
    if (fetched) return fetched;
  }

  return null;
}
