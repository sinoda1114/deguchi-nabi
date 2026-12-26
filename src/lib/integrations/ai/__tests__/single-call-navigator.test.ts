import { afterEach, describe, expect, test, vi } from "vitest";
import {
  buildNavigatorSearchPrompt,
  buildSharedGuideCacheKey,
  generateSingleCallNavigatorGuide,
  generateSingleCallNavigatorRun,
  getSharedSingleCallNavigatorGuide,
  getSharedSingleCallNavigatorRun,
  isRouteConsistent,
  peekSharedSingleCallNavigatorRun,
  retrySearchTimeoutMs,
  selectFinalGuide,
  type SingleCallNavigatorGuide,
} from "../single-call-navigator";
import type { Station } from "@/lib/domain/station";
import { UECHABE_DOGENZAKA } from "@/lib/eval/exit-quality-gate";
import { catalogGateCandidateFromStation } from "@/lib/services/catalog-facility-resolver";
import { ON_STATION_RAIL_LINE_LABEL } from "@/lib/integrations/route-provider/same-station-route";

const searchAndGenerateStructuredContentWithSearchText = vi.fn();
vi.mock("@/lib/integrations/ai/GeminiClient", () => ({
  searchAndGenerateStructuredContentWithSearchText: (...args: unknown[]) =>
    searchAndGenerateStructuredContentWithSearchText(...args),
}));

// JevClientのモック
const mockEvaluateRetryGate = vi.fn();
const mockIsJevAvailable = vi.fn();
const mockCreateJevConfig = vi.fn();
const mockSelectBestFacilityPair = vi.fn();
vi.mock("@/lib/integrations/ai/JevClient", () => ({
  evaluateRetryGate: (...args: unknown[]) => mockEvaluateRetryGate(...args),
  isJevAvailable: () => mockIsJevAvailable(),
  createJevConfig: () => mockCreateJevConfig(),
  selectBestFacilityPair: (...args: unknown[]) => mockSelectBestFacilityPair(...args),
  evaluateRouteConsistency: vi.fn(),
  evaluateFacilityCompleteness: vi.fn(),
}));

const NISHIYA: Station = {
  stationId: "st_nishiya",
  stationName: "西谷駅",
  operator: "相模鉄道",
  lines: ["相鉄本線", "相鉄新横浜線"],
  prefecture: "神奈川県",
  latitude: 35.4696,
  longitude: 139.5679,
};

const SHIBUYA: Station = {
  stationId: "st_shibuya",
  stationName: "渋谷駅",
  operator: "東急電鉄",
  lines: ["東急東横線", "京王井の頭線"],
  prefecture: "東京都",
  latitude: 35.658,
  longitude: 139.7016,
};

// 抽出結果のgateName/exitNameは検索フェーズの生テキスト(searchText)への逐語
// 一致が必須(isVerbatimInSearchText)。このテストファイルでは、有効な候補と
// して扱いたい名称を必ずこのテキストに含める。
const VALID_SEARCH_TEXT = "詳細情報: 降りる改札は道玄坂改札、利用する出口はA1出口です。";

const VALID_RAW = {
  lines: ["相鉄・東急直通線"],
  transferCount: 0,
  estimatedMinutes: 35,
  facilityCandidates: [{ gateName: "道玄坂改札", exitName: "A1出口", confidence: "medium" }],
  boardingCarNumber: 5,
  boardingDoorPosition: "1番ドア",
  boardingReason: "階段が近いため",
  boardingConfidence: "low",
};

function mockResult(data: unknown, searchText: string = VALID_SEARCH_TEXT) {
  return { data, searchText };
}

describe("buildNavigatorSearchPrompt", () => {
  test("出発駅・目的地駅・目的地ヒントをプロンプトに含める", () => {
    const prompt = buildNavigatorSearchPrompt(NISHIYA, SHIBUYA, "しゃぶしゃぶ×居酒屋 ウエチャベ");
    expect(prompt).toContain("西谷駅");
    expect(prompt).toContain("渋谷駅");
    expect(prompt).toContain("しゃぶしゃぶ×居酒屋 ウエチャベ");
  });

  test("目的地ヒントが無い場合(目的地が駅そのもの)は駅名のみで組み立てる", () => {
    const prompt = buildNavigatorSearchPrompt(NISHIYA, SHIBUYA, null);
    expect(prompt).toContain("渋谷駅");
    expect(prompt).not.toContain("付近の「");
  });

  test("出発駅と到着駅が同一IDのとき同一駅（乗車不要）の指示を含める", () => {
    const sakae: Station = {
      stationId: "hr_sakae",
      stationName: "栄駅",
      operator: "",
      lines: ["名古屋市営地下鉄東山線"],
      prefecture: "愛知県",
      latitude: 35.17,
      longitude: 136.908,
    };
    const prompt = buildNavigatorSearchPrompt(sakae, sakae, "焼肉ワガママ気まま");
    expect(prompt).toContain("同一駅（鉄道乗車不要）");
    expect(prompt).toContain(ON_STATION_RAIL_LINE_LABEL);
    expect(prompt).toContain("焼肉ワガママ気まま");
  });

  test("実在確認と適合性検証の分離・逆算手順・複数改札比較・確証条件を含める(改善プロンプトの骨子)", () => {
    const prompt = buildNavigatorSearchPrompt(NISHIYA, SHIBUYA, "ウエチャベ");
    expect(prompt).toContain("実在確認と適合性検証は別物");
    expect(prompt).toContain("目的地からの逆算");
    expect(prompt).toContain("複数改札がある駅での比較");
    expect(prompt).toContain("確証ありと判断するための条件");
  });

  test("収録改札は到着路線の条件つきで伝え、ほかの路線のための選定手順も残す", () => {
    const candidate = catalogGateCandidateFromStation(SHIBUYA, UECHABE_DOGENZAKA.coordinates);
    const prompt = buildNavigatorSearchPrompt(
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates,
      candidate
    );
    expect(prompt).toContain("最後の路線が東急東横線・");
    expect(prompt).toContain("収録データの「道玄坂改札」に確定");
    expect(prompt).toContain("それ以外の路線で着くときは「道玄坂改札」を前提にせず");
    expect(prompt).toContain("目的地からの逆算");
    expect(prompt).not.toContain("ハチ公改札");
  });

  test("収録改札が無いときは施設選定条項を足さない", () => {
    const prompt = buildNavigatorSearchPrompt(NISHIYA, SHIBUYA, "ウエチャベ");
    expect(prompt).not.toContain("【収録済みの改札】");
    expect(prompt).toContain("目的地からの逆算");
  });

  test("catalogGate が null なら座標があっても収録条項を出さない", () => {
    const prompt = buildNavigatorSearchPrompt(
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates,
      null
    );
    expect(prompt).not.toContain("【収録済みの改札】");
    expect(prompt).toContain("目的地からの逆算");
  });
});

describe("generateSingleCallNavigatorGuide", () => {
  afterEach(() => {
    vi.clearAllMocks();
    // JEVモックをリセット
    mockIsJevAvailable.mockReturnValue(false);
    mockCreateJevConfig.mockReturnValue(null);
    mockEvaluateRetryGate.mockResolvedValue({ shouldRetry: false });
    mockSelectBestFacilityPair.mockReset();
  });

  test("同一駅では transferCount 0 と同一駅ラインで guide を組み立てる", async () => {
    const sakae: Station = {
      stationId: "hr_sakae",
      stationName: "栄駅",
      operator: "",
      lines: ["名古屋市営地下鉄東山線"],
      prefecture: "愛知県",
      latitude: 35.17,
      longitude: 136.908,
    };
    const searchText = "降りる改札は矢場改札、利用する出口はラシック出口です。";
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult(
        {
          lines: [ON_STATION_RAIL_LINE_LABEL],
          transferCount: 0,
          estimatedMinutes: 4,
          facilityCandidates: [
            { gateName: "矢場改札", exitName: "ラシック出口", confidence: "medium" },
          ],
        },
        searchText
      )
    );

    const result = await generateSingleCallNavigatorGuide(
      "key",
      sakae,
      sakae,
      "焼肉ワガママ気まま"
    );

    expect(result?.lines).toEqual([ON_STATION_RAIL_LINE_LABEL]);
    expect(result?.transferCount).toBe(0);
    if (result?.facility.state === "confirmed") {
      expect(result.facility.pair.gate?.name).toBe("矢場改札");
      expect(result.facility.pair.exit?.name).toBe("ラシック出口");
    }
  });

  test("同一駅でモデルが transferCount 1 を返しても 0 に正規化する", async () => {
    const sakae: Station = {
      stationId: "hr_sakae",
      stationName: "栄駅",
      operator: "",
      lines: ["名古屋市営地下鉄東山線"],
      prefecture: "愛知県",
      latitude: 35.17,
      longitude: 136.908,
    };
    const searchText = "降りる改札は矢場改札、利用する出口はラシック出口です。";
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult(
        {
          lines: ["名古屋市営地下鉄"],
          transferCount: 1,
          estimatedMinutes: 3,
          facilityCandidates: [
            { gateName: "矢場改札", exitName: "ラシック出口", confidence: "medium" },
          ],
        },
        searchText
      )
    );

    const result = await generateSingleCallNavigatorGuide("key", sakae, sakae, "店");
    expect(result?.transferCount).toBe(0);
    expect(result?.lines).toEqual([ON_STATION_RAIL_LINE_LABEL]);
  });

  test("正常な抽出結果からguideを組み立てる(改札・出口は1組のみ→confirmed)", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(mockResult(VALID_RAW));

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");

    expect(result).not.toBeNull();
    expect(result?.lines).toEqual(["相鉄・東急直通線"]);
    expect(result?.facility).toEqual({
      state: "confirmed",
      pair: {
        gate: { name: "道玄坂改札", confidenceLevel: "medium" },
        exit: { name: "A1出口", confidenceLevel: "medium" },
        reason: null,
      },
    });
    expect(result?.boarding).toEqual({
      carNumber: 5,
      doorPosition: "1番ドア",
      reason: "階段が近いため",
      confidenceLevel: "low",
    });
  });

  describe("乗換駅", () => {
    const TRANSFER_TEXT =
      "相鉄本線で横浜へ行き、横浜駅で東急東横線に乗り換える。東急東横線は8号車が改札に近い。";
    const at = (name: string) => ({ alightStation: name, boardStation: name });
    const raw = (overrides: object) => ({
      lines: ["相鉄本線", "東急東横線"],
      transferCount: 1,
      estimatedMinutes: 50,
      ...overrides,
    });
    const transferStationsOf = async (overrides: object, searchText = TRANSFER_TEXT) => {
      searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
        mockResult(raw(overrides), searchText)
      );
      const guide = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
      return guide?.transferStationNames;
    };

    test("本文と全角半角の書き方が違うだけの乗換駅は落とさない", async () => {
      expect(
        await transferStationsOf({ transferStations: [at("YRP野比")] }, "ＹＲＰ野比駅で乗り換える。")
      ).toEqual(["YRP野比駅"]);
      expect(
        await transferStationsOf({ transferStations: [at("ＹＲＰ野比")] }, "ＹＲＰ野比駅で乗り換える。")
      ).toEqual(["YRP野比駅"]);
    });

    test("別の駅名の一部として出てくるだけの駅は採らない", async () => {
      expect(
        await transferStationsOf({ transferStations: [at("横浜")] }, "新横浜駅で乗り換える。")
      ).toBeNull();
      expect(
        await transferStationsOf(
          { transferStations: [at("横浜")] },
          "新横浜駅は通らず、横浜駅で乗り換える。"
        )
      ).toEqual(["横浜駅"]);
    });

    test("本文にある乗換駅を駅名に揃えて返す", async () => {
      expect(await transferStationsOf({ transferStations: [at("横浜")] })).toEqual(["横浜駅"]);
      expect(await transferStationsOf({ transferStations: [at("横浜駅")] })).toEqual(["横浜駅"]);
    });

    test("乗換が無ければ空配列を返す", async () => {
      expect(await transferStationsOf({ lines: ["相鉄本線"], transferCount: 0 })).toEqual([]);
    });

    test.each([
      ["乗換駅が無い", {}],
      ["本文に無い駅", { transferStations: [at("武蔵小杉")] }],
      ["乗換回数と数が合わない", { transferStations: [at("横浜")], transferCount: 2 }],
      ["路線の数が合わない", { transferStations: [at("横浜")], lines: ["相鉄本線"] }],
      ["出発駅と同じ", { transferStations: [at("西谷")] }],
      ["別の駅へ歩いて乗り換える", { transferStations: [{ alightStation: "横浜", boardStation: "西谷" }] }],
      ["形が違う", { transferStations: [1] }],
    ])("%s ときは未確認(null)にする", async (_label, overrides) => {
      expect(await transferStationsOf(overrides)).toBeNull();
    });
  });

  test("facilityCandidatesが2〜3件ならalternatives状態になる", async () => {
    const searchText =
      "利用する出口はみなみ西口(相鉄口)または5番街方面出口のいずれかです。改札は1階改札です。";
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult(
        {
          lines: ["相鉄本線"],
          transferCount: 0,
          estimatedMinutes: 10,
          facilityCandidates: [
            { gateName: "1階改札", exitName: "みなみ西口(相鉄口)", confidence: "medium" },
            { gateName: "1階改札", exitName: "5番街方面出口", confidence: "medium" },
          ],
        },
        searchText
      )
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.facility.state).toBe("alternatives");
    if (result?.facility.state === "alternatives") {
      expect(result.facility.pairs).toHaveLength(2);
      expect(result.facility.pairs.map((p) => p.exit?.name)).toEqual([
        "みなみ西口(相鉄口)",
        "5番街方面出口",
      ]);
    }
  });

  test("facilityCandidatesが4件以上ならunavailableに格下げされる(絞り込めていないとみなす)", async () => {
    const searchText = "候補A候補B候補C候補D";
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult(
        {
          lines: ["相鉄本線"],
          transferCount: 0,
          estimatedMinutes: 10,
          facilityCandidates: [
            { exitName: "候補A", confidence: "low" },
            { exitName: "候補B", confidence: "low" },
            { exitName: "候補C", confidence: "low" },
            { exitName: "候補D", confidence: "low" },
          ],
        },
        searchText
      )
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.facility.state).toBe("unavailable");
  });

  test("検索フェーズの生テキストに逐語で存在しない名称は棄却される(創作・補完の拒否)", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult(
        {
          lines: ["相鉄・東急直通線"],
          transferCount: 0,
          estimatedMinutes: 35,
          facilityCandidates: [{ gateName: "本文に存在しない改札名", confidence: "medium" }],
        },
        "本文には別の内容しか書かれていません。"
      )
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.facility.state).toBe("unavailable");
  });

  test("号車が未確認(boardingCarNumber省略)の場合、boardingはnullになる(断定を避ける挙動の維持)", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        lines: ["相鉄・東急直通線"],
        transferCount: 0,
        estimatedMinutes: 35,
        facilityCandidates: [{ gateName: "道玄坂改札", exitName: "A1出口", confidence: "medium" }],
      })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.boarding).toBeNull();
  });

  test("改札・出口が未確認(facilityCandidates省略)の場合はunavailableのまま(創作しない)", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        lines: ["相鉄・東急直通線"],
        transferCount: 0,
        estimatedMinutes: 35,
      })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.facility.state).toBe("unavailable");
  });

  test("改札名は明記されているがconfidenceだけ欠けている場合、棄却せずlowで採用する(本番再現バグの回帰テスト)", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult(
        {
          lines: ["相鉄本線"],
          transferCount: 0,
          estimatedMinutes: 13,
          facilityCandidates: [{ gateName: "1階改札（みなみ西口（相鉄口）側）" }],
        },
        "降りる改札は1階改札（みなみ西口（相鉄口）側）です。"
      )
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.facility).toEqual({
      state: "confirmed",
      pair: {
        gate: { name: "1階改札（みなみ西口（相鉄口）側）", confidenceLevel: "low" },
        exit: null,
        reason: null,
      },
    });
  });

  test.each(["口", "出口", "改札", "改札口", "出入口"])(
    "固有の名前ではない「%s」は出口として採用しない",
    async (exitName) => {
      searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
        mockResult({ ...VALID_RAW, facilityCandidates: [{ gateName: "道玄坂改札", exitName }] },
          "道玄坂改札を出て、改札口の先の出入口から出口へ進みます。")
      );

      const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
      expect(result?.facility).toMatchObject({
        state: "confirmed",
        pair: { gate: { name: "道玄坂改札" }, exit: null },
      });
    }
  );

  test("facilityCandidates自体が不正な型(配列でない)の場合はunavailableとして扱う", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        lines: ["相鉄・東急直通線"],
        transferCount: 0,
        estimatedMinutes: 35,
        facilityCandidates: "道玄坂改札",
      })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.facility.state).toBe("unavailable");
  });

  test("路線名に縮退生成の反復パターンが含まれる場合は無効として扱い、最終的にnullを返す", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        ...VALID_RAW,
        lines: ["瘉鉄改戳版最改版甘鉄改戳版最改版・瘉鉄改戳版最改版甘鉄改戳版最改版"],
      })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result).toBeNull();
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
  });

  test("同じ地名を含む直通の路線名でも経路を捨てない", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({ ...VALID_RAW, lines: ["相鉄新横浜線・東急新横浜線直通"] })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.lines).toEqual(["相鉄新横浜線・東急新横浜線直通"]);
  });

  test("改札名に異常に長い文字列が来た場合は採用しない(セキュリティ: 後段プロンプトへの汚染防止)", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        ...VALID_RAW,
        facilityCandidates: [
          { gateName: "あ".repeat(200), exitName: "A1出口", confidence: "medium" },
        ],
      })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.facility.state).toBe("confirmed");
    if (result?.facility.state === "confirmed") {
      expect(result.facility.pair.gate).toBeNull();
      expect(result.facility.pair.exit?.name).toBe("A1出口");
    }
  });

  test("号車が実在する編成両数の上限(16)を超える場合は採用しない(/ai-review指摘)", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        ...VALID_RAW,
        boardingCarNumber: 99,
      })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.boarding).toBeNull();
  });

  test("号車が上限(16)ちょうどの場合は採用する", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        ...VALID_RAW,
        boardingCarNumber: 16,
      })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result?.boarding?.carNumber).toBe(16);
  });

  test("1回目がnull・2回目が正常な場合、リトライして2回目の結果を返す", async () => {
    searchAndGenerateStructuredContentWithSearchText
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(mockResult(VALID_RAW));

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result).not.toBeNull();
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
  });

  test("2回ともnullの場合、最終的にnullを返し3回目は試行しない", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(null);

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(result).toBeNull();
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
  });

  test("改札・出口の情報が両方とも確認できない(facility unavailable)場合も再試行する。経路一致なら2回目を採用", async () => {
    const CONSISTENT_RAW = { ...VALID_RAW, lines: ["相鉄本線"] }; // 経路を統一
    searchAndGenerateStructuredContentWithSearchText
      .mockResolvedValueOnce(
        mockResult({
          lines: ["相鉄本線"],
          transferCount: 0,
          estimatedMinutes: 13,
        })
      )
      .mockResolvedValueOnce(mockResult(CONSISTENT_RAW));

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
    expect(result?.facility).toEqual({
      state: "confirmed",
      pair: {
        gate: { name: "道玄坂改札", confidenceLevel: "medium" },
        exit: { name: "A1出口", confidenceLevel: "medium" },
        reason: null,
      },
    });
  });

  test("再試行しても改札・出口が両方未確認のままの場合、経路情報は捨てず直近の結果を返す", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        lines: ["相鉄本線"],
        transferCount: 0,
        estimatedMinutes: 13,
      })
    );

    const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
    expect(result).not.toBeNull();
    expect(result?.lines).toEqual(["相鉄本線"]);
    expect(result?.facility.state).toBe("unavailable");
  });

  test("1回目で正常な結果が返る場合、2回目(リトライ)は呼ばれない", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(mockResult(VALID_RAW));

    await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(1);
  });

  test("収録改札があるとき facility unavailable でも施設再試行しない(経路の .first を維持)", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({
        lines: ["東急東横線"],
        transferCount: 0,
        estimatedMinutes: 13,
        boardingCarNumber: 8,
        boardingDoorPosition: "前方",
        boardingReason: "道玄坂改札の階段に近いため",
        boardingConfidence: "medium",
      })
    );

    const result = await generateSingleCallNavigatorGuide(
      "key",
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates
    );

    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(1);
    expect(result?.lines).toEqual(["東急東横線"]);
    expect(result?.boarding?.carNumber).toBe(8);
    expect(result?.facility.state).toBe("unavailable");
  });

  test("収録改札の路線と違う路線で着くときは、改札・出口が無ければ再試行する", async () => {
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult({ lines: ["JR山手線"], transferCount: 0, estimatedMinutes: 13 })
    );

    await generateSingleCallNavigatorGuide(
      "key",
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates
    );

    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
  });

  test("収録改札があっても 1 回目が null なら経路再試行する", async () => {
    searchAndGenerateStructuredContentWithSearchText
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(mockResult(VALID_RAW));

    const result = await generateSingleCallNavigatorGuide(
      "key",
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates
    );

    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
    expect(result?.lines).toEqual(["相鉄・東急直通線"]);

    const firstPrompt = String(searchAndGenerateStructuredContentWithSearchText.mock.calls[0]?.[1]);
    const retryPrompt = String(searchAndGenerateStructuredContentWithSearchText.mock.calls[1]?.[1]);
    expect(firstPrompt).toContain("【収録済みの改札】");
    expect(retryPrompt).not.toContain("【収録済みの改札】");
    expect(retryPrompt).toContain("目的地からの逆算");
  });

  test("収録改札の候補があり、1回目が70sでnullでも残り予算で再試行し first がそれを待つ", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    searchAndGenerateStructuredContentWithSearchText
      .mockImplementationOnce(async () => {
        now += 70_000;
        return null;
      })
      .mockImplementationOnce(async () => {
        now += 5_000;
        return mockResult(VALID_RAW);
      });

    const run = generateSingleCallNavigatorRun(
      "key",
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates
    );
    const first = await run.first;
    expect(first?.lines).toEqual(["相鉄・東急直通線"]);
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
    expect(searchAndGenerateStructuredContentWithSearchText.mock.calls[1]?.[6]).toBe(
      retrySearchTimeoutMs(70_000)
    );
    vi.mocked(Date.now).mockRestore();
  });

  test("1回目がヘッダ予算を使い切ってnullなら再試行しない", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    searchAndGenerateStructuredContentWithSearchText.mockImplementation(async () => {
      now += 100_000;
      return null;
    });

    const run = generateSingleCallNavigatorRun(
      "key",
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates
    );
    await expect(run.first).resolves.toBeNull();
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(1);
    vi.mocked(Date.now).mockRestore();
  });

  test("1回目が速いnullなら first は再試行結果を待つ", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    searchAndGenerateStructuredContentWithSearchText
      .mockImplementationOnce(async () => {
        now += 5_000;
        return null;
      })
      .mockImplementationOnce(async () => {
        now += 5_000;
        return mockResult(VALID_RAW);
      });

    const run = generateSingleCallNavigatorRun(
      "key",
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates
    );
    const first = await run.first;
    expect(first?.lines).toEqual(["相鉄・東急直通線"]);
    expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
    vi.mocked(Date.now).mockRestore();
  });

  test("収録改札があるとき alternatives でも JEV 候補選択を呼ばない", async () => {
    mockIsJevAvailable.mockReturnValue(true);
    mockCreateJevConfig.mockReturnValue({ apiKey: "jev" });
    mockSelectBestFacilityPair.mockResolvedValue({ selectedIndex: 0, reason: "should not run" });
    searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
      mockResult(
        {
          ...VALID_RAW,
          facilityCandidates: [
            { gateName: "道玄坂改札", exitName: "A1出口", confidence: "medium" },
            { gateName: "ハチ公改札", exitName: "ハチ公口", confidence: "medium" },
          ],
        },
        `${VALID_SEARCH_TEXT} ハチ公改札 ハチ公口`
      )
    );

    const result = await generateSingleCallNavigatorGuide(
      "key",
      NISHIYA,
      SHIBUYA,
      "ウエチャベ",
      UECHABE_DOGENZAKA.coordinates
    );

    expect(mockSelectBestFacilityPair).not.toHaveBeenCalled();
    expect(result?.facility.state).toBe("alternatives");
  });

  describe("JEV統合（Phase 1: retry gate判定）", () => {
    test("JEV_API_KEYが設定されていない場合、従来のルールベース判定を使用する", async () => {
      mockIsJevAvailable.mockReturnValue(false);
      searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
        mockResult({
          lines: ["相鉄本線"],
          transferCount: 0,
          estimatedMinutes: 13,
        })
      );

      const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
      
      // unavailableなのでretryされる（従来挙動）
      expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
      expect(mockEvaluateRetryGate).not.toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result?.facility.state).toBe("unavailable");
    });

    test("JEV_API_KEYが設定されている場合、JEVによる判定を使用する", async () => {
      mockIsJevAvailable.mockReturnValue(true);
      mockCreateJevConfig.mockReturnValue({ apiKey: "test_key" });
      mockEvaluateRetryGate.mockResolvedValue({ shouldRetry: false, reason: "JEV判定でretry不要" });

      searchAndGenerateStructuredContentWithSearchText.mockResolvedValue(
        mockResult({
          lines: ["相鉄本線"],
          transferCount: 0,
          estimatedMinutes: 13,
        })
      );

      const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
      
      // JEVがshouldRetry=falseを返したのでretryされない
      expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(1);
      expect(mockEvaluateRetryGate).toHaveBeenCalledTimes(1);
      expect(result).not.toBeNull();
      expect(result?.facility.state).toBe("unavailable");
    });

    test("JEVがshouldRetry=trueを返した場合、retryを実行する。経路一致なら2回目を採用", async () => {
      const CONSISTENT_RAW = { ...VALID_RAW, lines: ["相鉄本線"] };
      mockIsJevAvailable.mockReturnValue(true);
      mockCreateJevConfig.mockReturnValue({ apiKey: "test_key" });
      mockEvaluateRetryGate.mockResolvedValueOnce({ shouldRetry: true, reason: "JEV判定でretry必要" });

      searchAndGenerateStructuredContentWithSearchText
        .mockResolvedValueOnce(
          mockResult({
            lines: ["相鉄本線"],
            transferCount: 0,
            estimatedMinutes: 13,
          })
        )
        .mockResolvedValueOnce(mockResult(CONSISTENT_RAW));

      const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
      
      // 1回目でJEVがretryと判定、2回目で成功
      expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
      expect(mockEvaluateRetryGate).toHaveBeenCalledTimes(1); // 2回目はconfirmedなので呼ばれない
      expect(result?.facility.state).toBe("confirmed");
    });

    test("JEV判定がエラーの場合、ルールベース判定へフォールバックする。経路一致なので2回目も採用", async () => {
      mockIsJevAvailable.mockReturnValue(true);
      mockCreateJevConfig.mockReturnValue({ apiKey: "test_key" });
      mockEvaluateRetryGate.mockRejectedValue(new Error("JEV API error"));

      searchAndGenerateStructuredContentWithSearchText
        .mockResolvedValueOnce(
          mockResult({
            lines: ["相鉄本線"],
            transferCount: 0,
            estimatedMinutes: 13,
          })
        )
        .mockResolvedValueOnce(
          mockResult({
            lines: ["相鉄本線"],
            transferCount: 0,
            estimatedMinutes: 13,
          })
        );

      const result = await generateSingleCallNavigatorGuide("key", NISHIYA, SHIBUYA, "ウエチャベ");
      
      // JEVエラー時はルールベースへフォールバック、unavailableなのでretryされる
      // 両方unavailableなので1回目を維持
      expect(searchAndGenerateStructuredContentWithSearchText).toHaveBeenCalledTimes(2);
      expect(mockEvaluateRetryGate).toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result?.facility.state).toBe("unavailable");
    });
  });
});

const SHARED_GUIDE_OK: SingleCallNavigatorGuide = {
  lines: ["相鉄本線"],
  transferCount: 0,
  transferStationNames: [],
  estimatedMinutes: 35,
  arrivalPlatformNumber: null,
  boarding: {
    carNumber: 8,
    doorPosition: "前方",
    reason: "道玄坂改札の階段に近いため",
    confidenceLevel: "medium",
  },
  facility: { state: "unavailable", reason: "テスト用" },
};

describe("retrySearchTimeoutMs", () => {
  test("70s の1回目nullでも再試行時間を残す", () => {
    expect(retrySearchTimeoutMs(70_000)).toBe(25_000);
  });

  test("20s の速いnullは 55s 再試行", () => {
    expect(retrySearchTimeoutMs(20_000)).toBe(55_000);
  });

  test("予算不足なら再試行しない", () => {
    expect(retrySearchTimeoutMs(100_000)).toBeNull();
  });
});

describe("getSharedSingleCallNavigatorGuide", () => {
  test("同じキーで短時間内に呼ばれた場合、成功したfinalはgeneratorを1回しか実行しない(2重課金防止)", async () => {
    const generator = vi.fn().mockResolvedValue(SHARED_GUIDE_OK);
    const key = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "成功再利用");

    await getSharedSingleCallNavigatorGuide(key, generator);
    await getSharedSingleCallNavigatorGuide(key, generator);

    expect(generator).toHaveBeenCalledTimes(1);
  });

  test("決着したnullは再利用せず、次のgetSharedでgeneratorを再実行する(再検索が即落ちしない)", async () => {
    const generator = vi.fn().mockResolvedValue(null);
    const key = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "失敗は再利用しない");

    await getSharedSingleCallNavigatorGuide(key, generator);
    await getSharedSingleCallNavigatorGuide(key, generator);

    expect(generator).toHaveBeenCalledTimes(2);
  });

  test("in-flight中はfinalがnull予定でも同一runを共有する", async () => {
    const key = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "in-flight共有");
    let resolveFinal!: (value: SingleCallNavigatorGuide | null) => void;
    const pending = new Promise<SingleCallNavigatorGuide | null>((resolve) => {
      resolveFinal = resolve;
    });
    const generator = vi.fn(() => ({
      first: pending,
      final: pending,
    }));

    const run1 = getSharedSingleCallNavigatorRun(key, generator);
    const run2 = getSharedSingleCallNavigatorRun(key, generator);
    expect(generator).toHaveBeenCalledTimes(1);
    expect(run1).toBe(run2);

    resolveFinal(null);
    await pending;
    getSharedSingleCallNavigatorRun(key, generator);
    expect(generator).toHaveBeenCalledTimes(2);
  });

  test("異なるキーでは別々にgeneratorが実行される", async () => {
    const generator = vi.fn().mockResolvedValue(null);
    const keyA = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "別のキー用ヒントA");
    const keyB = buildSharedGuideCacheKey("st_nishiya", "st_yokohama", "別のキー用ヒントB");

    await getSharedSingleCallNavigatorGuide(keyA, generator);
    await getSharedSingleCallNavigatorGuide(keyB, generator);

    expect(generator).toHaveBeenCalledTimes(2);
  });
});

describe("peekSharedSingleCallNavigatorRun", () => {
  test("未登録キーは null で、generator は起動しない", () => {
    const key = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "peek-miss");
    expect(peekSharedSingleCallNavigatorRun(key)).toBeNull();
  });

  test("共有済み run を generator なしで返す", async () => {
    const key = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "peek-hit");
    const generator = vi.fn(() => ({
      first: Promise.resolve(null),
      final: Promise.resolve(null),
    }));
    getSharedSingleCallNavigatorRun(key, generator);
    const peeked = peekSharedSingleCallNavigatorRun(key);
    expect(peeked).not.toBeNull();
    expect(generator).toHaveBeenCalledTimes(1);
    await peeked?.first;
  });

  test("決着したnullのあとpeekはnullを返す(失敗runを号車に使わない)", async () => {
    const key = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "peek-after-null");
    await getSharedSingleCallNavigatorGuide(key, () => Promise.resolve(null));
    expect(peekSharedSingleCallNavigatorRun(key)).toBeNull();
  });
});

describe("buildSharedGuideCacheKey", () => {
  test("目的地座標が異なる場合は別キーになる(/ai-review指摘: 同名施設の別店舗を混同しないため)", () => {
    const keyA = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "同名店舗", {
      lat: 35.1,
      lng: 139.1,
    });
    const keyB = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "同名店舗", {
      lat: 35.2,
      lng: 139.2,
    });
    expect(keyA).not.toBe(keyB);
  });

  test("目的地座標が同じ場合は同じキーになる", () => {
    const keyA = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "同名店舗", {
      lat: 35.1,
      lng: 139.1,
    });
    const keyB = buildSharedGuideCacheKey("st_nishiya", "st_shibuya", "同名店舗", {
      lat: 35.1,
      lng: 139.1,
    });
    expect(keyA).toBe(keyB);
  });
});

describe("isRouteConsistent", () => {
  const createGuide = (
    lines: string[],
    transferCount: number,
    platform: string | null
  ): SingleCallNavigatorGuide => ({
    lines,
    transferCount,
    transferStationNames: [],
    estimatedMinutes: 35,
    arrivalPlatformNumber: platform,
    boarding: null,
    facility: { state: "unavailable", reason: "テスト用" },
  });

  afterEach(() => {
    vi.clearAllMocks();
    mockIsJevAvailable.mockReturnValue(false);
  });

  test("同じ路線・乗換回数・番線なら一致", async () => {
    const a = createGuide(["相鉄本線", "東急東横線"], 1, "3");
    const b = createGuide(["相鉄本線", "東急東横線"], 1, "3");
    expect(await isRouteConsistent(a, b)).toBe(true);
  });

  test("番線表記が異なっても数字が一致すれば一致（「3」vs「3番線」）", async () => {
    const a = createGuide(["東急東横線"], 0, "3");
    const b = createGuide(["東急東横線"], 0, "3番線");
    expect(await isRouteConsistent(a, b)).toBe(true);
  });

  test("番線表記が異なっても数字が一致すれば一致（「2」vs「2番ホーム」）", async () => {
    const a = createGuide(["東急東横線"], 0, "2");
    const b = createGuide(["東急東横線"], 0, "2番ホーム");
    expect(await isRouteConsistent(a, b)).toBe(true);
  });

  test("番線が片方nullなら一致とみなす", async () => {
    const a = createGuide(["東急東横線"], 0, "3");
    const b = createGuide(["東急東横線"], 0, null);
    expect(await isRouteConsistent(a, b)).toBe(true);
  });

  test("番線の数字が異なれば不一致", async () => {
    const a = createGuide(["東急東横線"], 0, "3");
    const b = createGuide(["東急東横線"], 0, "5");
    expect(await isRouteConsistent(a, b)).toBe(false);
  });

  test("路線名の中黒の有無は吸収される（「相鉄・JR直通線」vs「相鉄JR直通線」）", async () => {
    const a = createGuide(["相鉄・JR直通線"], 0, null);
    const b = createGuide(["相鉄JR直通線"], 0, null);
    expect(await isRouteConsistent(a, b)).toBe(true);
  });

  test("路線名の末尾「線」の有無は吸収される（「東急東横線」vs「東急東横」）", async () => {
    const a = createGuide(["東急東横線"], 0, null);
    const b = createGuide(["東急東横"], 0, null);
    expect(await isRouteConsistent(a, b)).toBe(true);
  });

  test("路線名の空白は吸収される（「東急 東横線」vs「東急東横線」）", async () => {
    const a = createGuide(["東急 東横線"], 0, null);
    const b = createGuide(["東急東横線"], 0, null);
    expect(await isRouteConsistent(a, b)).toBe(true);
  });

  test("路線名の部分一致は許容される（「東急東横線」⊃「東横線」）", async () => {
    const a = createGuide(["東急東横線"], 0, null);
    const b = createGuide(["東横線"], 0, null);
    expect(await isRouteConsistent(a, b)).toBe(true);
  });

  test("乗換回数が異なれば不一致", async () => {
    const a = createGuide(["相鉄本線", "東急東横線"], 1, "3");
    const b = createGuide(["相鉄本線", "東急東横線"], 0, "3");
    expect(await isRouteConsistent(a, b)).toBe(false);
  });

  test("到着路線（末尾）が異なれば不一致", async () => {
    const a = createGuide(["相鉄本線"], 0, null);
    const b = createGuide(["東急東横線"], 0, null);
    expect(await isRouteConsistent(a, b)).toBe(false);
  });

  test("ルールベースでtrue → JEV呼び出し不要（レイテンシ0）", async () => {
    // JEVが有効でも、ルールベースでtrueなら即座にtrueを返す
    mockIsJevAvailable.mockReturnValue(true);
    mockCreateJevConfig.mockReturnValue({ apiKey: "test_key" });
    
    const a = createGuide(["東急東横線"], 0, "3");
    const b = createGuide(["東急東横線"], 0, "3");
    
    const result = await isRouteConsistent(a, b);
    
    expect(result).toBe(true);
  });

  test("ルールベースでfalse + JEV未設定 → ルールベース結果（false）", async () => {
    mockIsJevAvailable.mockReturnValue(false);
    
    const a = createGuide(["相鉄本線"], 0, null);
    const b = createGuide(["東急東横線"], 0, null);
    
    const result = await isRouteConsistent(a, b);
    
    expect(result).toBe(false);
  });
});

describe("selectFinalGuide", () => {
  const createGuide = (
    lines: string[],
    transferCount: number,
    platform: string | null,
    facilityState: "unavailable" | "alternatives" | "confirmed"
  ): SingleCallNavigatorGuide => ({
    lines,
    transferCount,
    transferStationNames: [],
    estimatedMinutes: 35,
    arrivalPlatformNumber: platform,
    boarding: null,
    facility:
      facilityState === "unavailable"
        ? { state: "unavailable", reason: "テスト用" }
        : facilityState === "alternatives"
          ? {
              state: "alternatives",
              pairs: [
                {
                  gate: { name: "道玄坂改札", confidenceLevel: "medium" },
                  exit: { name: "A1出口", confidenceLevel: "medium" },
                  reason: null,
                },
              ],
            }
          : {
              state: "confirmed",
              pair: {
                gate: { name: "道玄坂改札", confidenceLevel: "high" },
                exit: { name: "A1出口", confidenceLevel: "high" },
                reason: null,
              },
            },
  });

  const withGateOnly = (guide: SingleCallNavigatorGuide, gate: string): SingleCallNavigatorGuide => ({
    ...guide,
    facility: {
      state: "confirmed",
      pair: { gate: { name: gate, confidenceLevel: "medium" }, exit: null, reason: null },
    },
  });

  afterEach(() => {
    vi.clearAllMocks();
    mockIsJevAvailable.mockReturnValue(false);
  });

  test("1回目がnull、2回目が正常なら2回目を返す", async () => {
    const first = null;
    const second = createGuide(["東急東横線"], 0, "3", "confirmed");
    expect(await selectFinalGuide(first, second)).toBe(second);
  });

  test("1回目が正常、2回目がnullなら1回目を返す", async () => {
    const first = createGuide(["東急東横線"], 0, "3", "unavailable");
    const second = null;
    expect(await selectFinalGuide(first, second)).toBe(first);
  });

  test("2回目が悪化（confirmed→alternatives）なら1回目を維持", async () => {
    const first = createGuide(["東急東横線"], 0, "3", "confirmed");
    const second = createGuide(["東急東横線"], 0, "3", "alternatives");
    expect(await selectFinalGuide(first, second)).toBe(first);
  });

  test("2回目が悪化（alternatives→unavailable）なら1回目を維持", async () => {
    const first = createGuide(["東急東横線"], 0, "3", "alternatives");
    const second = createGuide(["東急東横線"], 0, "3", "unavailable");
    expect(await selectFinalGuide(first, second)).toBe(first);
  });

  test("経路不一致なら1回目を維持（改善があっても矛盾を防ぐ）", async () => {
    const first = createGuide(["相鉄本線"], 0, null, "unavailable");
    const second = createGuide(["東急東横線"], 0, null, "confirmed");
    expect(await selectFinalGuide(first, second)).toBe(first);
  });

  describe("乗換駅", () => {
    const boarding = {
      carNumber: 3,
      doorPosition: "前方",
      reason: "階段に近い",
      confidenceLevel: "medium" as const,
    };
    const via = (
      stations: string[] | null,
      facilityState: "unavailable" | "confirmed"
    ): SingleCallNavigatorGuide => ({
      ...createGuide(["相鉄本線", "東急東横線"], 1, "3", facilityState),
      transferStationNames: stations,
      boarding,
    });

    test("乗換駅が違えば別の経路とみなし、1回目を維持する", async () => {
      const first = via(["横浜駅"], "unavailable");
      expect(await selectFinalGuide(first, via(["日吉駅"], "confirmed"))).toBe(first);
    });

    test("乗換駅が同じなら2回目の号車も使う", async () => {
      const result = await selectFinalGuide(
        via(["横浜駅"], "unavailable"),
        via(["横浜駅"], "confirmed")
      );
      expect(result?.facility.state).toBe("confirmed");
      expect(result?.boarding).toEqual(boarding);
    });

    test("2回目に号車がなくても、経路と改札が同じなら1回目の号車を残す", async () => {
      const first = withGateOnly(via(["横浜駅"], "confirmed"), "道玄坂改札");
      const result = await selectFinalGuide(first, {
        ...via(["横浜駅"], "confirmed"),
        boarding: null,
      });
      expect(result?.facility.state).toBe("confirmed");
      expect(result?.boarding).toEqual(boarding);
    });

    test("1回目の改札が分からなければ、1回目の号車は使わない", async () => {
      const result = await selectFinalGuide(via(["横浜駅"], "unavailable"), {
        ...via(["横浜駅"], "confirmed"),
        boarding: null,
      });
      expect(result?.boarding).toBeNull();
    });

    test("2回目で改札が変わったら、1回目の改札に合わせた号車は使わない", async () => {
      const first = withGateOnly(via(["横浜駅"], "confirmed"), "西改札");
      const result = await selectFinalGuide(first, {
        ...via(["横浜駅"], "confirmed"),
        boarding: null,
      });
      expect(result?.boarding).toBeNull();
    });

    test("2回目の乗換駅が不明なら、改札だけ使い号車は使わない", async () => {
      const result = await selectFinalGuide(via(["横浜駅"], "unavailable"), via(null, "confirmed"));
      expect(result?.facility.state).toBe("confirmed");
      expect(result?.boarding).toBeNull();
    });
  });

  test("改札だけ確定した1回目より、出口も確定した2回目を採用する", async () => {
    const complete = createGuide(["東急東横線"], 0, "3", "confirmed");
    const first = withGateOnly(complete, "道玄坂改札");
    const result = await selectFinalGuide(first, complete);
    expect(result?.facility).toEqual(complete.facility);
  });

  test("2回目も改札だけなら1回目を維持する", async () => {
    const complete = createGuide(["東急東横線"], 0, "3", "confirmed");
    const first = withGateOnly(complete, "道玄坂改札");
    expect(await selectFinalGuide(first, withGateOnly(complete, "西改札"))).toBe(first);
  });

  test("経路一致 & 改善（unavailable→confirmed）なら2回目のfacilityを採用", async () => {
    const first = createGuide(["東急東横線"], 0, "3", "unavailable");
    const second = createGuide(["東急東横線"], 0, "3", "confirmed");
    const result = await selectFinalGuide(first, second);
    
    expect(result?.lines).toEqual(first.lines);
    expect(result?.facility.state).toBe("confirmed");
  });

  test("経路一致 & 改善（unavailable→alternatives）なら2回目のfacilityを採用", async () => {
    const first = createGuide(["東急東横線"], 0, "3", "unavailable");
    const second = createGuide(["東急東横線"], 0, "3", "alternatives");
    const result = await selectFinalGuide(first, second);
    
    expect(result?.lines).toEqual(first.lines);
    expect(result?.facility.state).toBe("alternatives");
  });

  test("番線表記が異なっても数字一致なら経路一致として改善を採用（「3」vs「3番線」）", async () => {
    const first = createGuide(["東急東横線"], 0, "3", "unavailable");
    const second = createGuide(["東急東横線"], 0, "3番線", "confirmed");
    const result = await selectFinalGuide(first, second);
    
    expect(result?.facility.state).toBe("confirmed");
  });

  test("路線名の中黒有無が異なっても経路一致として改善を採用", async () => {
    const first = createGuide(["相鉄・東急直通線"], 0, null, "unavailable");
    const second = createGuide(["相鉄東急直通線"], 0, null, "confirmed");
    const result = await selectFinalGuide(first, second);
    
    expect(result?.facility.state).toBe("confirmed");
  });
});
