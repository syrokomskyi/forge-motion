const visible = (k, q) => {
    const same = k.scope.kind === q.scope.kind && k.scope.id === q.scope.id;
    const pub = k.scope.kind === "public" && q.publicGranted === true;
    return same || pub;
};
const tokenize = (s) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2));
export function retrieveKnowledge(entries, q) {
    const cap = q.cap ?? 12;
    const refs = new Set(q.refs ?? []);
    const tags = new Set(q.tags ?? []);
    const textTokens = tokenize(q.text ?? "");
    const eligible = entries.filter((k) => {
        if (!visible(k, q))
            return false; // scope boundary — private never crosses
        if (k.status !== "approved")
            return false; // only approved knowledge is usable
        if (q.context && k.excludes.includes(q.context))
            return false; // excluded for this task
        return true;
    });
    const score = (k) => {
        let s = 0;
        if (refs.has(k.id))
            s += 1000;
        for (const a of k.applies_to)
            if (tags.has(a))
                s += 100;
        if (textTokens.size) {
            const body = tokenize(`${k.id} ${k.applies_to.join(" ")} ${k.provenance.join(" ")}`);
            for (const t of textTokens)
                if (body.has(t))
                    s += 1;
        }
        return s;
    };
    const ranked = eligible
        .map((k) => ({ k, s: score(k) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.k.id.localeCompare(b.k.id))
        .slice(0, cap)
        .map((x) => x.k);
    const revisions = {};
    for (const k of ranked)
        revisions[k.id] = k.body_sha256;
    return { hits: ranked, revisions };
}
