/**
 * 职责：`core/embed` 域门面——只 re-export 公开接口，跨域调用方只允许 import 本文件。
 * 依赖方向：embed 内部模块 → shared/score；不 import host/backend/keeper。
 */
export { EMBED_CODES, EmbedError, embedConfig, embedProtocol, embedTexts, semanticBudgetMs } from './embed/provider.js'
export { prefetchQueryVector } from './embed/query-vector.js'
export { embedHealth } from './embed/health.js'
export { installEmbedWarmup, runEmbedWarm } from './embed/warm.js'
export { installVectorCatchup } from './embed/catchup.js'
export { runVectorBackfill, maybeEnqueueBackfill } from './embed/backfill.js'
export { fuseSemantic } from './embed/fuse.js'
export { SEMANTIC_DUP_COS, pickSemanticCandidate } from './embed/semantic-judge.js'
export {
  MAX_VECTOR_ATTEMPTS, cosine, currentVectorMeta, deserializeVector, ensureVectorMeta,
  duePendingCount, invalidateVectorsFor, pendingRows, readyRows, resetVectorsForModel, retryFailedVectors, serializeVector, vectorCounts, vectorHealth,
  writeVectors, markFailed,
} from './embed/store.js'
