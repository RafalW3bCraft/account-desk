// Optional adapters for a single developer's loopback-only demo server.
import { Buffer } from "node:buffer";
export function localProviders(env, http = fetch) {
  const mapped = (client, key) => env["DESK_" + client.toUpperCase() + "_" + key];
  function available(client) {
    return {
      slack: Boolean(env.SLACK_BOT_TOKEN && mapped(client, "SLACK_CHANNEL")),
      notion: Boolean(env.NOTION_TOKEN && mapped(client, "NOTION_PAGE")),
      voice: Boolean(env.ELEVENLABS_API_KEY && env.ELEVENLABS_VOICE_ID),
    };
  }
  async function request(url, options) {
    const res = await http(url, { ...options, redirect: "error", signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error("Provider returned HTTP " + res.status);
    return res;
  }
  async function invoke(client, action, text) {
    if (!["slack-read", "slack-post", "notion-read", "notion-append", "voice-generate"].includes(action))
      throw new Error("Unsupported provider action.");
    const name = action.split("-")[0];
    if (!available(client)[name]) throw new Error("Configure this client connection first.");
    if (name === "slack") {
      const channel = mapped(client, "SLACK_CHANNEL");
      const headers = { authorization: "Bearer " + env.SLACK_BOT_TOKEN, "content-type": "application/json" };
      const read = action === "slack-read";
      const res = await request(
        read
          ? "https://slack.com/api/conversations.history?limit=3&channel=" + encodeURIComponent(channel)
          : "https://slack.com/api/chat.postMessage",
        read
          ? { headers }
          : {
              method: "POST",
              headers,
              body: JSON.stringify({ channel, text, unfurl_links: false, unfurl_media: false }),
            },
      );
      const data = await res.json();
      if (data.ok !== true) throw new Error("Slack did not confirm the operation.");
      return read
        ? {
            text: (data.messages || [])
              .map((m) => m.text)
              .join("\n")
              .slice(0, 1800),
          }
        : { id: data.ts, destination: channel };
    }
    if (name === "notion") {
      const page = mapped(client, "NOTION_PAGE"),
        read = action === "notion-read";
      const root = "https://api.notion.com/v1/blocks/" + encodeURIComponent(page) + "/children";
      const headers = {
        authorization: "Bearer " + env.NOTION_TOKEN,
        "notion-version": "2022-06-28",
        "content-type": "application/json",
      };
      const body = {
        children: [
          {
            object: "block",
            type: "paragraph",
            paragraph: { rich_text: [{ type: "text", text: { content: text } }] },
          },
        ],
      };
      const res = await request(
        root + (read ? "?page_size=10" : ""),
        read ? { headers } : { method: "PATCH", headers, body: JSON.stringify(body) },
      );
      const data = await res.json();
      if (!Array.isArray(data.results)) throw new Error("No Notion receipt.");
      return read
        ? {
            text: data.results
              .flatMap((b) => (b[b.type]?.rich_text || []).map((t) => t.plain_text))
              .join("\n")
              .slice(0, 1800),
          }
        : { id: data.results[0]?.id, destination: page };
    }
    const url = "https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(env.ELEVENLABS_VOICE_ID);
    const res = await request(url, {
      method: "POST",
      headers: {
        "xi-api-key": env.ELEVENLABS_API_KEY,
        "content-type": "application/json",
        accept: "audio/mpeg",
      },
      body: JSON.stringify({ text, model_id: "eleven_multilingual_v2" }),
    });
    if (res.headers.get("content-type")?.split(";")[0] !== "audio/mpeg" || !res.body)
      throw new Error("Expected MPEG audio.");
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > 2_000_000) throw new Error("Unexpected audio size.");
      chunks.push(chunk);
    }
    if (!size) throw new Error("Empty audio response.");
    const bytes = Buffer.concat(chunks);
    return { id: res.headers.get("request-id") || crypto.randomUUID(), audio: bytes.toString("base64") };
  }
  function info(client) {
    return {
      ...available(client),
      voiceId: env.ELEVENLABS_VOICE_ID || "",
      channel: mapped(client, "SLACK_CHANNEL") || "",
      page: mapped(client, "NOTION_PAGE") || "",
    };
  }
  return { invoke, info };
}
