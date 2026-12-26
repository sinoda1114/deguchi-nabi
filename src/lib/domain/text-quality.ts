const DEFAULT_MIN_SUBSTRING_LENGTH = 4;

/**
 * LLM の縮退生成を疑わせる反復があるか。同じ並びが隣り合うときだけ反復とみなす。
 * 「相鉄新横浜線・東急新横浜線直通」のように、離れて同じ地名が出る路線名は正常。
 */
export function hasRepetitionArtifact(
  text: string,
  minSubstringLength: number = DEFAULT_MIN_SUBSTRING_LENGTH
): boolean {
  return new RegExp(`(.{${minSubstringLength},})[・、,/\\s]?\\1`, "s").test(text);
}
