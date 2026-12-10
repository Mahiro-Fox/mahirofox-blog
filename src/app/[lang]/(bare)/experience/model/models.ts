import type { ViewerModel } from '@/lib/experience/viewer-model-types';

export type { ExpressionPreset } from '@/lib/experience/unity-facial';
export type {
  ViewerPart,
  ViewerAnimation,
  ViewerModel,
} from '@/lib/experience/viewer-model-types';

const R2_UPLOADS_ORIGIN = process.env.NEXT_PUBLIC_UPLOADS_ORIGIN;
export const VIEWER_MODELS: ViewerModel[] = [
  {
    id: 'kipfel',
    name: 'Kipfel',
    url: `${R2_UPLOADS_ORIGIN}/uploads/model/kipfel/kipfel.vrm`,
    // url: '/kipfel.vrm',
    // 尾巴伸到身体后方很远，用 Hips 骨骼定位圆心就不会被带偏
    pivotNode: 'Hips',
    interactiveChains: ['Tail', 'Ear', 'Hair'],
    expressionPresetsPrefix: 'uploads/model/kipfel/expression-presets/',
    animations: [
      {
        name: 'Standing',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/kipfel/animation/kipfel_stand_still.vrma`,
        boneRotations: { 'Hair_Back.001': [0, 0, 0] },
      },
      {
        name: 'Sit',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/kipfel/animation/kipfel_sit.vrma`,
        boneRotations: { 'Hair_Back.001': [0, 0, 0] },
      },
      {
        name: 'Prone01',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/kipfel/animation/kipfel_prone01_still.vrma`,
        boneRotations: { 'Hair_Back.001': [65.538, 0, 0] },
      },
      {
        name: 'Prone02',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/kipfel/animation/kipfel_prone02_still.vrma`,
      },
      {
        name: 'FallShort',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/kipfel/animation/kipfel_fall_short.vrma`,
      },
      {
        name: 'Crouch',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/kipfel/animation/kipfel_crouch_still.vrma`,
        boneRotations: { 'Hair_Back.001': [0, 0, 0] },
      },
    ],
    parts: [
      { id: 'Item_Bag', nodes: ['Item_Bag'] },
      { id: 'Item_Boots', nodes: ['Item_Boots'] },
      { id: 'Item_DressingPad', nodes: ['Item_DressingPad'] },
      { id: 'Item_FishBone', nodes: ['Item_FishBone'] },
      { id: 'Item_Glasses', nodes: ['Item_Glasses'], defaultShow: false },
      { id: 'Item_NameTag', nodes: ['Item_NameTag'] },
      { id: 'Outfit_Cap', nodes: ['Outfit_Cap'] },
      { id: 'Outfit_Shirts', nodes: ['Outfit_Shirts'] },
      { id: 'Outfit_Shorts', nodes: ['Outfit_Shorts'] },
      { id: 'Outfit_Socks', nodes: ['Outfit_Socks'] },
      { id: 'Outfit_Vest', nodes: ['Outfit_Vest'] },
      { id: 'Underwear', nodes: ['UnderWear_Pants', 'UnderWear_Tops'] },
      { id: 'Cat_Tail', nodes: ['Cat_Tail'] },
      { id: 'Cat_Ear', nodes: ['Cat_Ear'], defaultShow: false },
    ],
  },
  {
    id: 'eku',
    name: 'Eku',
    url: `${R2_UPLOADS_ORIGIN}/uploads/model/eku/eku.vrm`,
    // url: '/Eku.vrm',
    // 本地导出的 VRMA；脸部 FX 用 expressions 驱动，VRMA 导出器不支持 blendshape
    animations: [
      {
        name: 'Standing',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/eku/animation/Standing.vrma`,
      },
      {
        name: 'Prone',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/eku/animation/prone.vrma`,
      },
      {
        name: 'Crouching',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/eku/animation/Crouching.vrma`,
      },
      // 睡觉姿势需要闭眼，blink 是 Eku.vrm 自带的 preset
      {
        name: 'AFK',
        url: `${R2_UPLOADS_ORIGIN}/uploads/model/eku/animation/AFK_Action_Loop_VRSuya.vrma`,
        expressions: { blink: 1 },
      },
    ],
    pivotNode: 'Hips',
    interactiveChains: ['Tail', 'Ear', 'Hair', 'OneSideUp', 'Ahoge'],
    // R2 上的 .anim 目录，加载时自动解析；
    expressionPresetsPrefix: 'uploads/model/eku/expression-presets/',
    parts: [
      { id: 'jacket', nodes: ['Jacket'] },
      { id: 'sweater', nodes: ['Sleeveless_Sweater'] },
      { id: 'underwear', nodes: ['Bra', 'Underwear'] },
      { id: 'spats', nodes: ['Spats'] },
      { id: 'socks', nodes: ['Knee_Socks'] },
      { id: 'shoes', nodes: ['Pumps'] },
      { id: 'necklace', nodes: ['Necklace'] },
      {
        id: 'accessory',
        nodes: ['Acc ChocoBand', 'Acc_HairRibbonPin', 'Acc_HairTie'],
      },
      { id: 'Animal_Ear', nodes: ['Animal_Ear'] },
      { id: 'Tail', nodes: ['Tail'] },
    ],
  },
];
