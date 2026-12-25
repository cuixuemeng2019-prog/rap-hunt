/**
 * Cloudflare Worker Cron Trigger for DopeMusicCN
 * Reliably dispatches GitHub Actions `.github/workflows/update.yml` every hour
 * via `workflow_dispatch`, bypassing GitHub Actions' free-tier `schedule` throttling.
 *
 * Required Worker Secret:
 *   - GITHUB_TOKEN : GitHub Fine-grained PAT with `Actions: Read and write`
 *                    scoped ONLY to `cuixuemeng2019-prog/rap-hunt`
 *
 * Optional Worker Variables:
 *   - GITHUB_OWNER    (default: "cuixuemeng2019-prog")
 *   - GITHUB_REPO     (default: "rap-hunt")
 *   - GITHUB_WORKFLOW (default: "update.yml")
 *   - GITHUB_REF      (default: "main")
 */

async function dispatchGitHubWorkflow(env) {
  const token = String(env.GITHUB_TOKEN || '').trim();
  if (!token) {
    throw new Error('Missing Worker secret: GITHUB_TOKEN');
  }

  const owner = env.GITHUB_OWNER || 'cuixuemeng2019-prog';
  const repo = env.GITHUB_REPO || 'rap-hunt';
  const workflow = env.GITHUB_WORKFLOW || 'update.yml';
  const ref = env.GITHUB_REF || 'main';

  const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'DopeMusicCN-Cron-Worker/1.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref }),
  });

  if (resp.status !== 204) {
    const errBody = await resp.text().catch(() => '');
    throw new Error(`GitHub dispatch failed (HTTP ${resp.status}): ${errBody.slice(0, 300)}`);
  }

  return { ok: true, status: resp.status, repo: `${owner}/${repo}`, workflow, ref };
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      dispatchGitHubWorkflow(env)
        .then((res) => {
          console.log('[DopeMusicCN Cron] Dispatched successfully:', JSON.stringify(res));
        })
        .catch((err) => {
          console.error('[DopeMusicCN Cron] Dispatch error:', err instanceof Error ? err.message : String(err));
          throw err;
        })
    );
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/trigger') {
      const expected = String(env.TRIGGER_SECRET || '').trim();
      const auth = String(request.headers.get('authorization') || '');
      if (!expected || auth !== `Bearer ${expected}`) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
      try {
        const res = await dispatchGitHubWorkflow(env);
        return new Response(JSON.stringify(res), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
        );
      }
    }

    return new Response(
      JSON.stringify({
        service: 'dopemusiccn-hourly-cron',
        status: 'active',
        schedule: '0 * * * *',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  },
};
