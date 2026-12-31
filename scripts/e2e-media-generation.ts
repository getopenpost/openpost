// A stand-in for the media generation API. Its models, limits and prices are
// made up; the app must work with whatever this list says.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const generationKey = "e2e-generation-key";

const fixtures = fileURLToPath(new URL("../tests/app/fixtures", import.meta.url));
const picture = { name: "picture", type: "image", list: false, required: true };
const shape = { name: "aspect_ratio", type: "string", values: ["16:9", "9:16"], default: "16:9" };
const length = { name: "duration", type: "integer", min: 2, max: 12, default: 4 };
const models = [
  {
    id: "sample-motion",
    name: "Sample Motion",
    type: "video",
    description: "Short clips from words or a picture.",
    modes: [
      {
        mode: "write",
        label: "From text",
        inputs: [],
        options: [
          shape,
          length,
          { name: "audio", type: "boolean", default: true },
          { name: "grain_level", type: "number", min: 0, max: 1 },
          { name: "layers", type: "matrix", default: [] },
        ],
      },
      { mode: "animate", label: "From a picture", inputs: [picture], options: [length] },
    ],
  },
  {
    id: "sample-picture",
    name: "Sample Picture",
    type: "image",
    modes: [
      { mode: "draw", label: "From text", inputs: [], options: [shape] },
      { mode: "change", label: "Change a picture", inputs: [picture], options: [] },
    ],
  },
  {
    id: "sample-voice",
    name: "Sample Voice",
    type: "audio",
    modes: [{ mode: "speak", label: "Read text aloud", inputs: [], options: [] }],
  },
];

interface Job {
  id: string;
  type: string;
  prompt: string;
  polls: number;
}
const jobs = new Map<string, Job>();
const keys = new Map<string, string>();
const requests: unknown[] = [];

function refuse(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status });
}

function view(job: Job, origin: string) {
  const failed = job.prompt.includes("impossible");
  const done = job.polls >= 2;
  const contentType = { video: "video/mp4", image: "image/jpeg", audio: "audio/mpeg" }[job.type];
  return {
    id: job.id,
    status: done ? (failed ? "failed" : "succeeded") : job.polls > 0 ? "running" : "queued",
    output:
      done && !failed
        ? [{ url: `${origin}/studiorouter/files/${job.type}`, content_type: contentType }]
        : [],
    error:
      done && failed ? { code: "failed", message: "The sample model could not make this." } : null,
    cost_usd: done && !failed ? 0.12 : null,
  };
}

/** Answers requests under /studiorouter, or returns undefined for any other path. */
export async function mediaGeneration(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/studiorouter/")) return;
  const route = url.pathname.slice("/studiorouter".length);
  if (route === "/requests") return Response.json(requests);
  if (route === "/v1/models") return Response.json({ data: models });
  if (route.startsWith("/files/")) {
    const file = {
      video: "product-screenshots/study-sos-demo.mp4",
      image: "product-demos/estrela-28.jpg",
      audio: "product-demos/lisbon-beat.mp3",
    }[route.slice("/files/".length)];
    return file
      ? new Response(Bun.file(path.join(fixtures, file)))
      : new Response("", { status: 404 });
  }
  if (request.headers.get("authorization") !== `Bearer ${generationKey}`)
    return refuse(401, "unauthorized", "Missing or invalid API key.");
  if (route === "/v1/balance") return Response.json({ balance_usd: 5 });
  if (route === "/v1/files") {
    await request.arrayBuffer();
    return Response.json({ url: `${url.origin}/studiorouter/files/image` }, { status: 201 });
  }
  if (route === "/v1/estimate" || route === "/v1/generations") {
    const body = (await request.json()) as {
      model: string;
      prompt?: string;
      options?: Record<string, unknown>;
    };
    const model = models.find((item) => item.id === body.model);
    if (!model) return refuse(404, "not_found", "There is no such model.");
    const seconds = Number(body.options?.duration ?? 4);
    if (seconds > 12) return refuse(400, "invalid_request", "duration must be at most 12.");
    if (route === "/v1/estimate")
      return Response.json({ estimated_cost_usd: Math.round(seconds * 3) / 100 });
    const key = request.headers.get("idempotency-key") ?? "";
    let job = jobs.get(keys.get(key) ?? "");
    if (!job) {
      requests.push(body);
      job = { id: `job_${jobs.size + 1}`, type: model.type, prompt: body.prompt ?? "", polls: 0 };
      jobs.set(job.id, job);
      keys.set(key, job.id);
    }
    return Response.json(view(job, url.origin), { status: 202 });
  }
  const job = jobs.get(route.replace("/v1/jobs/", ""));
  if (!job) return refuse(404, "not_found", "There is no such generation.");
  job.polls += 1;
  return Response.json(view(job, url.origin));
}
