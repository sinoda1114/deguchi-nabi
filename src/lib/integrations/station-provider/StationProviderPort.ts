import type {
  BoardingPosition,
  Coordinates,
  Platform,
  Station,
  StationFacility,
} from "@/lib/domain/station";
import type { UniqueChosenGate } from "@/lib/domain/facility-recommendation";
import type { GuideStep, UnifiedArrivalGuide } from "@/lib/domain/route";

/**
 * 到着区間の乗車（乗る駅・線区・方面）と降りる駅名。
 * 目的地施設名・座標は持たない（号車生成器に改札を再選定させない）。
 */
export type ArrivalRide = {
  fromStationId: string;
  fromStationName: string;
  arrivalStationName: string;
  platformId: string;
  line: string;
  direction: string;
};

export interface StationProviderPort {
  searchStations(query: string): Promise<Station[]>;
  getStation(stationId: string): Promise<Station | null>;
  getPlatforms(stationId: string): Promise<Platform[]>;
  /**
   * destinationHintは目的地施設名(place由来の目的地のみ)。渡すとAI生成時、
   * 目的地に最も近い改札・出口を優先して検索する(検証実験で目的地名を
   * 検索クエリに含めると精度が大きく向上することを確認済み)。
   */
  getFacilities(stationId: string, destinationHint?: string | null): Promise<StationFacility[]>;
  /**
   * 号車・ドア位置を取得する。platformId は判明していれば渡す(空文字列可)。
   * stationName/line/direction を元にAI下書き生成する。
   */
  getBoardingPosition(
    stationId: string,
    stationName: string,
    platformId: string,
    line: string,
    direction: string
  ): Promise<BoardingPosition | null>;
  /**
   * 選んだ改札（UniqueChosenGate）に近い号車だけを生成する任意メソッド。
   * 無条件 getBoardingPosition とは別操作。未実装なら呼ばれず号車は null
   * （無条件号車へ黙って落ちない。2026-07-20 西谷→横浜の再発防止）。
   */
  getBoardingForChosenGate?(
    ride: ArrivalRide,
    gate: UniqueChosenGate
  ): Promise<BoardingPosition | null>;
  nearestStations(
    latitude: number,
    longitude: number,
    limit: number
  ): Promise<Station[]>;
  /**
   * 改札から出口までの改札後方向・自由通路・地下街等の詳細導線(GuideStep[])を
   * 補う任意メソッド(docs/04 §Phase 2.5)。未実装のアダプターは単に呼ばれない
   * (呼び出し側はoptional chainingで安全に呼ぶ想定。既存の全実装・テスト
   * ダブルへの影響を避けるため、必須メソッドにはしていない)。
   */
  getArrivalGuideNarrativeSteps?(
    stationId: string,
    stationName: string,
    gateName: string,
    exitName: string,
    arrivalStationCoordinates?: Coordinates | null
  ): Promise<GuideStep[]>;
  /**
   * 乗車位置・改札・出口・改札後の徒歩ルートを1回の検索セッションで統合生成する
   * 任意メソッド(council議論2026-07-20)。accessibleモード以外で試す。未実装の
   * アダプターは単に呼ばれない(既存のgetArrivalGuideNarrativeStepsと同方針)。
   *
   * arrivalLine(到着駅に着く最後の路線)/originDirectionは乗車位置(号車・ドア位置)の決定に使う
   * (2026-07-20追加、fix/unified-guide-boarding-and-operator-disambiguation)。
   *
   * originStationIdは2026-07-21追加(単一呼び出し方式、single-call-navigator.ts)。
   * RouteProviderPort.findRailRoutesと同じ生成結果を共有するための共有キャッシュ
   * キー(buildSharedGuideCacheKey)、および出発駅の完全な位置情報(同名駅の
   * 曖昧性解消)取得に使う任意パラメータ(既存実装は無視してよい)。
   */
  getUnifiedArrivalGuide?(
    stationId: string,
    stationName: string,
    operator: string,
    lines: string[],
    originStationName: string,
    arrivalLine: string,
    originDirection: string,
    destinationHint: string | null,
    stationCoordinates: Coordinates | null,
    destinationPlaceCoordinates: Coordinates | null,
    originStationId?: string
  ): Promise<UnifiedArrivalGuide | null>;
}
