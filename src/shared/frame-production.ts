import productCapacity from '../../resources/frame/product-capacity.json';
export const FRAME_ASSET_PLAN_CONCURRENCY = 5;
export const FRAME_IMAGE_TASK_CONCURRENCY = 5;
export const PRODUCTION_VIDEO_TASK_CONCURRENCY = 3;
export const PROJECT_VIDEO_TASK_CONCURRENCY = 2;
export const FRAME_PRODUCT_CAPACITY = Object.freeze(productCapacity);
export const FRAME_SCRIPT_MAX_CHARS = FRAME_PRODUCT_CAPACITY.scriptChars;

export const frameAssetWorkScope = (projectId: string, assetId: string) => `project:${projectId}:asset:${assetId}`;
export const frameProjectWorkPrefix = (projectId: string) => `project:${projectId}:`;
