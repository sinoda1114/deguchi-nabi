/**
 * Vercel 上(production / preview)で動いているか。Vercel が VERCEL_ENV を必ず設定する。
 * 濫用対策(Turnstile・レートリミット)は Vercel 上では設定漏れや障害で素通りさせず
 * 拒否し、ローカル開発とテストでは従来どおり通す。
 */
export function isDeployedOnVercel(): boolean {
  return Boolean(process.env.VERCEL_ENV);
}
