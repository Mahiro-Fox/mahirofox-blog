import { z } from 'zod';

const vector = z.tuple([z.number(), z.number(), z.number()]);
const rotation = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const permissions = z.object({
  allowSelf: z.boolean(),
  allowOthers: z.boolean(),
});
const component = z.object({
  path: z.string(),
  root: z.string(),
  enabled: z.boolean(),
  active: z.boolean(),
  parameter: z.string(),
  radius: z.number().nonnegative(),
});
const contact = component.extend({
  ...permissions.shape,
  shapeType: z.enum(['Sphere', 'Capsule', 'Box']),
  receiverType: z.enum(['Constant', 'OnEnter', 'Proximity']),
  position: vector,
  rotation,
  size: vector,
  height: z.number(),
  minVelocity: z.number(),
  localOnly: z.boolean(),
  useFaceProximity: z.boolean(),
  collisionTags: z.array(z.string()),
});

const limits = {
  maxAngleX: z.number(),
  maxAngleZ: z.number(),
  limitRotation: rotation,
};
const joint = z.object({
  ...limits,
  path: z.string(),
  endpoint: z.literal(false).optional(),
  radius: z.number().nonnegative(),
  ratio: z.number().min(0).max(1),
});
const endpoint = z.object({ path: z.string(), endpoint: z.literal(true) });
const chain = z.object({
  spring: z.int().nonnegative(),
  joints: z
    .array(z.union([joint, endpoint]))
    .min(2)
    .refine((items) =>
      items.every((item, i) => !item.endpoint || i === items.length - 1)
    ),
});
const physBone = component.extend({
  ...limits,
  limitType: z.enum(['None', 'Angle', 'Hinge', 'Polar']),
  multiChildType: z.enum(['Ignore', 'First', 'Average']),
  endpointPosition: vector,
  ignoreTransforms: z.array(z.string()),
  ignoreOtherPhysBones: z.boolean(),
  allowGrabbing: z.enum(['False', 'True', 'Other']),
  grabFilter: permissions,
  grabMovement: z.number(),
  snapToHand: z.boolean(),
  chains: z.array(chain),
});

export const interactionSchema = z
  .object({
    contacts: z.array(contact),
    physBones: z.array(physBone),
  })
  .superRefine(({ physBones }, ctx) => {
    const claimed = new Set<number>();
    physBones.forEach((bone, i) => {
      bone.chains.forEach(({ spring }, j) => {
        if (claimed.has(spring))
          ctx.addIssue({
            code: 'custom',
            path: ['physBones', i, 'chains', j, 'spring'],
            message: '弹簧链重复绑定',
          });
        claimed.add(spring);
      });
    });
  });

export type BundleInteractions = z.infer<typeof interactionSchema>;
