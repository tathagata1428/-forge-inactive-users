import Resolver from '@forge/resolver';
import api, { route, storage } from '@forge/api';

const resolver = new Resolver();

/**
 * Fetches all active Atlassian users in pages.
 */
async function fetchAllJiraUsers() {
  const users = [];
  let startAt = 0;
  const maxResults = 200;

  while (true) {
    const response = await api
      .asApp()
      .requestJira(
        route`/rest/api/3/users/search?maxResults=${maxResults}&startAt=${startAt}`
      );

    if (!response.ok) {
      throw new Error(`Jira user search failed: ${response.status}`);
    }

    const page = await response.json();
    if (!page.length) break;

    users.push(...page.filter((u) => u.active && u.accountType === 'atlassian'));
    if (page.length < maxResults) break;
    startAt += maxResults;
  }

  return users;
}

/**
 * Fetches a map of accountId -> last_active (ISO string or null) for all org
 * users via the Atlassian Admin Org API.  Requires org-admin credentials.
 * Returns null if credentials are absent or the API is unavailable.
 */
/**
 * Fetches a map of accountId -> last_active using the Atlassian Org Admin API.
 * Requires an Organization API Key (Bearer token) from admin.atlassian.com.
 */
async function fetchOrgLastActiveMap(orgApiKey) {
  if (!orgApiKey) {
    console.log('[OrgAPI] no key configured');
    return null;
  }
  try {
    const headers = { Authorization: `Bearer ${orgApiKey}`, Accept: 'application/json' };

    const orgsResp = await api.fetch('https://api.atlassian.com/admin/v1/orgs', { headers });
    console.log('[OrgAPI] GET /orgs status:', orgsResp.status);
    if (!orgsResp.ok) {
      console.error('[OrgAPI] /orgs error body:', await orgsResp.text());
      return null;
    }
    const orgsData = await orgsResp.json();
    const orgId = orgsData.data?.[0]?.id;
    console.log('[OrgAPI] orgId:', orgId, 'total orgs:', orgsData.data?.length);
    if (!orgId) return null;

    const map = new Map();
    let cursor = null;
    do {
      const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const resp = await api.fetch(
        `https://api.atlassian.com/admin/v1/orgs/${encodeURIComponent(orgId)}/users${qs}`,
        { headers }
      );
      console.log('[OrgAPI] GET /users status:', resp.status);
      if (!resp.ok) {
        console.error('[OrgAPI] /users error body:', await resp.text());
        break;
      }
      const data = await resp.json();
      console.log('[OrgAPI] users page size:', data.data?.length, 'sample last_active:', data.data?.[0]?.last_active);
      if (data.data?.[0]) console.log('[OrgAPI] sample user keys:', Object.keys(data.data[0]).join(','));
      if (data.data?.[0]?.product_access) console.log('[OrgAPI] sample product_access:', JSON.stringify(data.data[0].product_access));
      const _now = Date.now();
      const _DAY = 1000 * 60 * 60 * 24;
      // Products to exclude from the dashboard (out-of-scope platforms).
      const EXCLUDED_KEYS = ['trello', 'bitbucket', 'statuspage', 'opsgenie', 'halp'];

      for (const u of data.data ?? []) {
        if (u.account_id) map.set(u.account_id, {
          lastActive: u.last_active ?? null,
          email: u.email ?? null,
          products: (u.product_access ?? [])
            .filter(p => !EXCLUDED_KEYS.some(ex => (p.key ?? '').toLowerCase().includes(ex)))
            .map(p => {
              const pts = p.last_active ? new Date(p.last_active).getTime() : null;
              return {
                key: p.key,
                name: p.name,
                siteId: p.siteId ?? null,
                url: p.url ?? null,
                lastActive: p.last_active ?? null,
                daysInactive: pts !== null ? Math.floor((_now - pts) / _DAY) : null,
              };
            }),
        });
      }
      const nextUrl = data.links?.next;
      cursor = nextUrl ? new URL(nextUrl).searchParams.get('cursor') : null;
    } while (cursor);

    console.log('[OrgAPI] map size:', map.size);
    return map;
  } catch (e) {
    console.error('[OrgAPI] exception:', e.message);
    return null;
  }
}

/**
 * Checks Confluence for the user's most recently modified contribution.
 * Returns ISO date string or null.
 */
async function getLastActiveFromConfluence(accountId) {
  try {
    const resp = await api.asApp().requestConfluence(
      route`/wiki/rest/api/content/search?cql=contributor="${accountId}" ORDER BY lastmodified DESC&limit=1&expand=version`
    );
    if (!resp.ok) {
      console.log('[Confluence]', accountId, 'search status:', resp.status);
      return null;
    }
    const data = await resp.json();
    const when = data.results?.[0]?.version?.when ?? null;
    console.log('[Confluence]', accountId, '->', when ?? 'null');
    return when;
  } catch (e) {
    console.error('[Confluence]', accountId, 'error:', e.message);
    return null;
  }
}

/**
 * Falls back to estimating last Jira activity for a user by finding their
 * most recently updated issue (assignee or reporter).
 */
async function getLastActiveFromJira(accountId) {
  const response = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jql: `assignee = "${accountId}" OR reporter = "${accountId}" ORDER BY updated DESC`,
      maxResults: 1,
      fields: ['updated'],
    }),
  });

  if (!response.ok) {
    console.error('[JQL] POST failed for', accountId, response.status, await response.text());
    return null;
  }

  const data = await response.json();
  const result = data.issues?.[0]?.fields?.updated ?? null;
  console.log('[JQL]', accountId, '->', result ?? 'null (no issues)');
  return result;
}

/**
 * Reads stored admin credentials (storage takes priority over env vars).
 */
async function getAdminAuth() {
  const email = (await storage.get('adminEmail')) || process.env.ATLASSIAN_ADMIN_EMAIL;
  const token = (await storage.get('adminToken')) || process.env.ATLASSIAN_ADMIN_TOKEN;
  console.log('[Auth] email from storage:', email || '(missing)', '| token present:', !!token, '| token length:', token?.length ?? 0);
  if (!email || !token) return null;
  return 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');
}

async function getOrgApiKey() {
  return (await storage.get('orgApiKey')) || null;
}

/**
 * Uses the admin User Management API to get the email for a user whose
 * email is not visible via the Jira API (privacy settings).
 */
async function getEmailFromAdminApi(accountId, auth) {
  if (!auth) {
    console.log('[Email] no auth configured, skipping admin API');
    return null;
  }
  try {
    const resp = await api.fetch(
      `https://api.atlassian.com/users/${encodeURIComponent(accountId)}/manage`,
      { headers: { Authorization: auth, Accept: 'application/json' } }
    );
    console.log('[Email]', accountId, 'status:', resp.status);
    if (!resp.ok) {
      console.error('[Email]', accountId, 'error body:', await resp.text());
      return null;
    }
    const data = await resp.json();
    console.log('[Email]', accountId, 'keys:', Object.keys(data).join(','), 'email:', data.email ?? data.account?.email ?? '(missing)');
    return data.email ?? data.account?.email ?? null;
  } catch (e) {
    console.error('[Email]', accountId, 'exception:', e.message);
    return null;
  }
}

/**
 * Fetches every Jira group via the bulk groups API.
 */
async function fetchAllJiraGroups() {
  const groups = [];
  let startAt = 0;
  while (true) {
    const resp = await api.asUser().requestJira(
      route`/rest/api/3/group/bulk?maxResults=50&startAt=${startAt}`
    );
    if (!resp.ok) { console.error('[Groups] bulk API failed:', resp.status); break; }
    const data = await resp.json();
    const page = data.values ?? [];
    groups.push(...page.map(g => g.name));
    if (data.isLast || page.length === 0) break;
    startAt += 50;
  }
  console.log('[Groups] fetched', groups.length, 'groups total');
  return groups;
}

/**
 * Applies keyword-based product detection to a list of group names.
 * Returns a productKey → [groupName] mapping and saves it to storage.
 */
async function detectAndSaveGroupMappings(allGroups) {
  const mapping = {};
  for (const [productKey, keywords] of Object.entries(PRODUCT_KEYWORDS)) {
    const matched = allGroups.filter(name => {
      const lower = name.toLowerCase();
      return keywords.some(kw => lower.includes(kw)) &&
             lower.includes('users') &&
             !lower.includes('admin');
    });
    if (matched.length) mapping[productKey] = matched;
  }
  if (Object.keys(mapping).length) {
    await storage.set('groupMappings', mapping);
    console.log('[AutoDetect] saved mappings:', JSON.stringify(mapping));
  }
  return mapping;
}

// ── resolvers ─────────────────────────────────────────────────────────────────

resolver.define('getConfig', async () => {
  const email         = await storage.get('adminEmail');
  const hasToken      = !!(await storage.get('adminToken'));
  const hasOrgKey     = !!(await storage.get('orgApiKey'));
  const groupMappings = (await storage.get('groupMappings')) ?? {};
  return {
    configured: !!(email && hasToken),
    email:      email ?? '',
    hasOrgKey,
    groupMappings,
  };
});

resolver.define('saveConfig', async ({ payload }) => {
  const { email, token, orgApiKey, groupMappings } = payload;
  if (email)         await storage.set('adminEmail',    email.trim());
  if (token)         await storage.set('adminToken',    token.trim());
  if (orgApiKey)     await storage.set('orgApiKey',     orgApiKey.trim());
  if (groupMappings) await storage.set('groupMappings', groupMappings);
  return { success: true };
});

resolver.define('getDashboard', async () => {
  const allUsers = await fetchAllJiraUsers();
  const now = Date.now();
  const DAY = 1000 * 60 * 60 * 24;

  const orgApiKey = await getOrgApiKey();

  // Auto-detect group mappings on first use (when nothing is saved yet).
  let storedMappings = (await storage.get('groupMappings')) ?? {};
  if (Object.keys(storedMappings).length === 0) {
    try {
      const allGroups = await fetchAllJiraGroups();
      storedMappings = await detectAndSaveGroupMappings(allGroups);
    } catch (e) {
      console.error('[AutoDetect] first-run detection failed:', e.message);
    }
  }

  // Identify the current user (the admin running the app) — they're clearly active.
  let currentUserId = null;
  try {
    const selfResp = await api.asUser().requestJira(route`/rest/api/3/myself`);
    if (selfResp.ok) currentUserId = (await selfResp.json()).accountId;
  } catch {}
  console.log('[Dashboard] current user:', currentUserId);

  // Org API (Bearer) gives accurate last_active across all Atlassian products.
  // Falls back to Jira JQL if org key is not configured.
  const orgMap = await fetchOrgLastActiveMap(orgApiKey);

  const enriched = await Promise.all(
    allUsers.map(async (user) => {
      const orgEntry      = orgMap?.get(user.accountId) ?? null;
      const orgLastActive = orgEntry?.lastActive ?? null;

      // Extract per-product Org API dates — tracks logins (delayed by a few hours).
      const newestDate = (dates) => dates.filter(Boolean).reduce((a, b) => new Date(a) > new Date(b) ? a : b, null) || null;
      const orgJiraDate = newestDate(
        (orgEntry?.products ?? []).filter(p => (p.key ?? '').toLowerCase().includes('jira')).map(p => p.lastActive)
      );
      const orgConfluenceDate = (orgEntry?.products ?? []).find(p =>
        (p.key ?? '').toLowerCase().includes('confluence')
      )?.lastActive ?? null;

      // CQL/JQL checks: track editing activity in near real-time.
      const [jiraFromJql, confluenceFromCql] = await Promise.all([
        getLastActiveFromJira(user.accountId),
        getLastActiveFromConfluence(user.accountId),
      ]);

      // Combine Org API per-product dates with JQL/CQL — take the most recent from each source.
      const jiraLastActive       = newestDate([orgJiraDate, jiraFromJql]);
      const confluenceLastActive = newestDate([orgConfluenceDate, confluenceFromCql]);

      // Effective last active = most recent across all sources.
      const allDates = [orgLastActive, jiraLastActive, confluenceLastActive].filter(Boolean);
      const lastActive = allDates.length > 0
        ? allDates.reduce((a, b) => (new Date(a) > new Date(b) ? a : b))
        : null;

      // Confidence in the inactivity assessment.
      const confidence = orgLastActive                              ? 'high'
        : jiraLastActive && confluenceLastActive                    ? 'medium'
        : jiraLastActive || confluenceLastActive                    ? 'low'
        : /* no data at all */                                        'none';

      // Merge Org API products (have accurate lastActive dates) with live Jira group
      // membership (immediately reflects re-enabled licences before Org API propagates).
      const orgProducts   = orgEntry?.products ?? [];
      const groupProducts = await inferProductsFromGroups(user.accountId, storedMappings);
      const orgKeys       = new Set(orgProducts.map(p => p.key));
      const products      = [
        ...orgProducts,
        ...groupProducts.filter(p => !orgKeys.has(p.key)),
      ];

      // Jira hides emails; fall back to Org API (which always has email for managed users).
      const emailAddress =
        user.emailAddress ||
        orgEntry?.email ||
        '';

      // If this is the user currently running the app, treat them as active today.
      const isCurrentUser = user.accountId === currentUserId;
      const effectiveLastActive = isCurrentUser ? new Date(now).toISOString() : (lastActive ?? null);
      const ts = effectiveLastActive ? new Date(effectiveLastActive).getTime() : null;
      const daysInactive = isCurrentUser ? 0 : (ts !== null ? Math.floor((now - ts) / DAY) : null);
      return {
        accountId:    user.accountId,
        displayName:  user.displayName,
        emailAddress,
        lastActive:   effectiveLastActive,
        daysInactive,
        products,
        isCurrentUser,
        confidence:            isCurrentUser ? 'high' : confidence,
        jiraLastActive:        isCurrentUser ? new Date(now).toISOString() : jiraLastActive,
        confluenceLastActive:  isCurrentUser ? null : confluenceLastActive,
      };
    })
  );

  const inactiveCount = enriched.filter(
    (u) => u.daysInactive === null || u.daysInactive >= 30
  ).length;

  return {
    stats: { totalUsers: allUsers.length, inactiveCount },
    users: enriched,
  };
});

// Product key → display name (used by the group fallback below).
const PRODUCT_NAMES = {
  'jira-software':         'Jira Software',
  'confluence':            'Confluence',
  'jira-service-desk':     'Jira Service Management',
  'jira-customer-service': 'Jira Customer Service',
};

// Keywords used to identify licensed groups per product key.
// Matches both standard names (jira-software-users-*) and generic org names (jira-users-*).
const PRODUCT_KEYWORDS = {
  'jira-software':         ['jira-software', 'jira-users'],
  'jira-service-desk':     ['jira-servicemanagement', 'servicedesk', 'service-desk'],
  'jira-customer-service': ['jira-customer-service', 'customer-service', 'customer-portal'],
  'confluence':            ['confluence'],
};

/**
 * Fallback: infer which products a user has by checking their Jira group memberships.
 * Used when the Org API returns no product_access for a user (e.g. propagation delay
 * after re-enabling, or user was removed from org but still active in Jira).
 * Returns product stubs with no lastActive/daysInactive data.
 */
async function inferProductsFromGroups(accountId, storedMappings) {
  try {
    const resp = await api.asApp().requestJira(
      route`/rest/api/3/user/groups?accountId=${accountId}`
    );
    if (!resp.ok) return [];
    const rawGroups = await resp.json();
    const groupList = Array.isArray(rawGroups) ? rawGroups : (rawGroups.groups ?? []);
    console.log('[GroupFallback]', accountId, 'groups:', groupList.map(g => g.name).join(', ') || '(none)');

    const products = [];
    for (const [productKey, productName] of Object.entries(PRODUCT_NAMES)) {
      const configuredNames = storedMappings?.[productKey];
      let matched = false;
      if (configuredNames?.length) {
        const nameSet = new Set(configuredNames.map(n => n.toLowerCase()));
        matched = groupList.some(g => nameSet.has(g.name.toLowerCase()));
      } else {
        const keywords = PRODUCT_KEYWORDS[productKey] ?? [];
        matched = groupList.some(g => {
          const lower = g.name.toLowerCase();
          return keywords.some(kw => lower.includes(kw)) &&
                 lower.includes('users') &&
                 !lower.includes('admin');
        });
      }
      if (matched) {
        products.push({ key: productKey, name: productName, siteId: null, url: null, lastActive: null, daysInactive: null });
      }
    }
    console.log('[GroupFallback]', accountId, 'inferred products:', products.map(p => p.key).join(', ') || '(none)');
    return products;
  } catch (e) {
    console.error('[GroupFallback]', accountId, 'error:', e.message);
    return [];
  }
}

resolver.define('disableLicense', async ({ payload }) => {
  const { accountId, productKey } = payload;

  // Fetch user's groups from Jira using app credentials for reliable access.
  const groupsResp = await api.asApp().requestJira(
    route`/rest/api/3/user/groups?accountId=${accountId}`
  );
  if (!groupsResp.ok) {
    throw new Error(`Could not fetch user groups: ${groupsResp.status}`);
  }
  const rawGroups = await groupsResp.json();
  const groupList = Array.isArray(rawGroups) ? rawGroups : (rawGroups.groups ?? []);
  console.log('[DisableLicense]', accountId, 'all groups:', groupList.map(g => g.name).join(', ') || '(none)');

  // Check for manually-configured groups first; fall back to keyword auto-detection.
  const storedMappings = (await storage.get('groupMappings')) ?? {};
  const configuredNames = storedMappings[productKey]; // string[] | undefined

  let matching;
  if (configuredNames?.length) {
    // Exact match against configured group names.
    const nameSet = new Set(configuredNames.map(n => n.toLowerCase()));
    matching = groupList.filter(g => nameSet.has(g.name.toLowerCase()));
    console.log('[DisableLicense]', accountId, productKey, 'using configured groups:', matching.map(g => g.name).join(', '));
  } else {
    // Auto-detect using keyword list.
    const keywords = PRODUCT_KEYWORDS[productKey];
    if (!keywords) {
      throw new Error(
        `License revocation for "${productKey}" is not supported via API. ` +
        `Manage it at admin.atlassian.com → Products → User access.`
      );
    }
    matching = groupList.filter(g => {
      const lower = g.name.toLowerCase();
      return keywords.some(kw => lower.includes(kw)) &&
             lower.includes('users') &&
             !lower.includes('admin');
    });
    console.log('[DisableLicense]', accountId, productKey, 'auto-detected groups:', matching.map(g => g.name).join(', '));
  }

  if (matching.length === 0) {
    throw new Error(
      `No licensed groups found for "${productKey}". ` +
      `Configure the group names in Settings → License Group Mappings, ` +
      `or manage manually at admin.atlassian.com.`
    );
  }

  for (const group of matching) {
    const r = await api.asApp().requestJira(
      route`/rest/api/3/group/user?groupname=${group.name}&accountId=${accountId}`,
      { method: 'DELETE' }
    );
    console.log('[DisableLicense] removed from', group.name, 'status:', r.status);
    if (!r.ok && r.status !== 404) {
      const text = await r.text();
      throw new Error(`Failed removing from "${group.name}": ${r.status}: ${text}`);
    }
  }

  return { success: true };
});

resolver.define('suspendUsers', async ({ payload }) => {
  const { accountIds } = payload;
  const orgApiKey      = await getOrgApiKey();

  const results = await Promise.allSettled(
    accountIds.map(async (accountId) => {
      console.log('[Suspend] suspending:', accountId);

      if (!orgApiKey) {
        throw new Error('Org API Key is not configured. Go to Settings and add your Org API Key from admin.atlassian.com.');
      }

      // Deactivate via the User Management lifecycle API (requires Org API Key as Bearer).
      // This is the correct endpoint for suspending access across all Atlassian products.
      const mr = await api.fetch(
        `https://api.atlassian.com/users/${encodeURIComponent(accountId)}/manage/lifecycle/disable`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${orgApiKey}`,
            Accept:        'application/json',
            'Content-Type': 'application/json',
          },
        }
      );
      console.log('[Suspend] lifecycle/disable status:', mr.status);
      if (mr.ok || mr.status === 204) return accountId;

      const body = await mr.text().catch(() => '');
      console.error('[Suspend] lifecycle/disable failed:', mr.status, body);
      throw new Error(`Suspend failed (${mr.status}): ${body}`);
    })
  );

  return results.map((r, i) => ({
    accountId: accountIds[i],
    success:   r.status === 'fulfilled',
    error:     r.status === 'rejected' ? r.reason.message : null,
  }));
});

resolver.define('listJiraGroups', async () => {
  return (await fetchAllJiraGroups()).sort();
});

resolver.define('autoDetectGroups', async () => {
  const allGroups = await fetchAllJiraGroups();
  const mapping   = await detectAndSaveGroupMappings(allGroups);
  return { mapping, allGroups: allGroups.sort() };
});

export const handler = resolver.getDefinitions();
