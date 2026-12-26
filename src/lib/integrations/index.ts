import { AiStationAdapter } from "./station-provider/AiStationAdapter";
import { GooglePlaceAdapter } from "./place-provider/GooglePlaceAdapter";
import { AiRouteAdapter } from "./route-provider/AiRouteAdapter";
import type { PlaceProviderPort } from "./place-provider/PlaceProviderPort";
import type { StationProviderPort } from "./station-provider/StationProviderPort";
import type { RouteProviderPort } from "./route-provider/RouteProviderPort";

/**
 * 外部サービスの実体を選ぶ場所。呼び出し側は Port だけに依存する。
 * API キーが未設定でも代わりのデータは無く、そのキーを使う検索が失敗する。
 */
const geminiApiKey = process.env.GEMINI_API_KEY;
const serperApiKey = process.env.SERPER_API_KEY;
const jinaApiKey = process.env.JINA_API_KEY;
export const stationProvider: StationProviderPort = new AiStationAdapter(
  geminiApiKey ?? "",
  serperApiKey ?? "",
  jinaApiKey ?? null
);

export const routeProvider: RouteProviderPort = new AiRouteAdapter(
  geminiApiKey ?? "",
  stationProvider
);

const googlePlacesApiKey = process.env.GOOGLE_PLACES_API_KEY;
export const placeProvider: PlaceProviderPort = new GooglePlaceAdapter(
  googlePlacesApiKey ?? "",
  stationProvider
);
