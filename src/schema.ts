import { z } from "zod";

export const OKF_VERSION = "0.2";
export const LEGACY_OKF_VERSION = "0.1";

const safeConceptPath = z
  .string()
  .min(1)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_./-]*\.md$/, "must be a relative .md path")
  .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), {
    message: "must remain inside the bundle",
  })
  .refine((value) => value.split("/").slice(0, -1).every((segment) => !segment.toLowerCase().endsWith(".md")), {
    message: "directory segments must not end in .md",
  })
  .refine((value) => !["index.md", "log.md"].includes(value.split("/").at(-1) ?? ""), {
    message: "index.md and log.md are reserved",
  });

const actorEventSchema = z.object({
  by: z.string().trim().min(1),
  at: z.string().trim().min(1).optional(),
});

const usageWindowSchema = z.object({
  from: z.string().trim().min(1),
  to: z.string().trim().min(1),
});

const sourceSchema = z.object({
  resource: z.string().trim().min(1),
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).optional(),
  author: z.string().trim().min(1).optional(),
  usage_count: z.number().int().nonnegative().optional(),
  last_modified: z.string().trim().min(1).optional(),
  usage_window: usageWindowSchema.optional(),
}).catchall(z.json());

const parameterSchema = z.object({
  name: z.string().trim().min(1),
  type: z.string().trim().min(1),
  required: z.boolean(),
}).catchall(z.json());

const executorSchema = z.object({
  resource: z.string().trim().min(1),
  receipt: z.array(z.string().trim().min(1)).default([]),
}).catchall(z.json());

const attesterSchema = z.object({
  resource: z.string().trim().min(1),
}).catchall(z.json());

export const conceptSchema = z.object({
  path: safeConceptPath,
  type: z.string().trim().min(1),
  title: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1).optional(),
  resource: z.string().trim().optional(),
  tags: z.array(z.string().trim().min(1)).default([]),
  body: z.string().default(""),
  sources: z.array(sourceSchema).optional(),
  usage_window: usageWindowSchema.optional(),
  generated: actorEventSchema.optional(),
  verified: z.union([actorEventSchema, z.array(actorEventSchema)]).optional(),
  status: z.enum(["draft", "stable", "deprecated"]).optional(),
  stale_after: z.string().trim().min(1).optional(),
  runtime: z.string().trim().min(1).optional(),
  parameters: z.array(parameterSchema).optional(),
  computation: z.string().trim().min(1).optional(),
  executor: executorSchema.optional(),
  attester: attesterSchema.optional(),
  metadata: z.record(z.string(), z.json()).optional(),
});

export const bundlePlanSchema = z.object({
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  concepts: z.array(conceptSchema).min(1).max(100),
}).superRefine((plan, context) => {
  const paths = new Map<string, number>();
  for (const [index, concept] of plan.concepts.entries()) {
    const normalized = concept.path.toLocaleLowerCase();
    const previous = paths.get(normalized);
    if (previous !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["concepts", index, "path"],
        message: `duplicates concepts[${previous}].path on case-insensitive filesystems`,
      });
    } else {
      paths.set(normalized, index);
    }
  }
});

export type Concept = z.infer<typeof conceptSchema>;
export type BundlePlan = z.infer<typeof bundlePlanSchema>;
