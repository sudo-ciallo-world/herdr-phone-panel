import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
/** Optional local invalidations. Only a complete, live set of pane IDs can
 * replace the per-pane part of a direct Herdr subscription. */
export function followStatus(endpoint, notice, coverage, retryMs = 10000) {
    const local = process.env.LOCALAPPDATA;
    if (process.platform !== "win32" || !local)
        return;
    const hash = createHash("sha256").update(endpoint.toLowerCase()).digest("hex").slice(0, 24);
    const descriptor = path.join(local, "HerdrSessionParking", `status-${hash}.json`);
    let closed = false;
    let current;
    let timer;
    function retry() {
        if (closed)
            return;
        timer = setTimeout(discover, retryMs);
        timer.unref();
    }
    async function discover() {
        if (closed)
            return;
        let id;
        try {
            const meta = JSON.parse(await readFile(descriptor, "utf8"));
            id = meta.id;
            if (typeof id !== "string" ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
                return retry();
        }
        catch {
            return retry();
        }
        if (closed)
            return;
        const stream = net.createConnection("\\\\.\\pipe\\herdr-status-v1-" + id);
        current = stream;
        let ids;
        let buffer = "";
        stream.setTimeout(1500, () => stream.destroy());
        stream.setEncoding("utf8");
        stream.on("error", () => stream.destroy());
        stream.on("close", () => {
            if (closed || stream !== current)
                return;
            current = undefined;
            if (ids)
                coverage(new Set());
            retry();
        });
        stream.on("data", (chunk) => {
            if (closed || stream !== current)
                return;
            buffer += chunk;
            if (buffer.length > 65536)
                return stream.destroy();
            let end;
            while ((end = buffer.indexOf("\n")) >= 0) {
                const line = buffer.slice(0, end);
                buffer = buffer.slice(end + 1);
                if (ids && !line)
                    continue;
                try {
                    const item = JSON.parse(line);
                    if (!ids) {
                        if (item.v !== 1 || !Array.isArray(item.panes) || !item.panes.length ||
                            !item.panes.every((p) => typeof p === "string" && p.length && p.length < 256))
                            return stream.destroy();
                        ids = new Set(item.panes);
                        stream.setTimeout(5500);
                        coverage(ids);
                    }
                    else if (ids.has(item.pane)) {
                        notice(item.pane);
                    }
                    else
                        return stream.destroy();
                }
                catch {
                    return stream.destroy();
                }
            }
        });
    }
    void discover();
    return () => {
        closed = true;
        clearTimeout(timer);
        current?.destroy();
    };
}
