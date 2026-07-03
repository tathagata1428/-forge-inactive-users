import React, { useState, useEffect, useCallback, useMemo } from 'react';
import ForgeReconciler, {
  Box,
  Heading,
  Text,
  Button,
  Inline,
  Stack,
  DynamicTable,
  Badge,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Spinner,
  EmptyState,
  Textfield,
  Label,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// ── helpers ───────────────────────────────────────────────────────────────────

const formatDate = (iso) => {
  if (!iso) return 'Never';
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
  });
};

const pct = (part, total) =>
  total ? `${Math.round((part / total) * 100)}%` : '0%';

const makeBar = (value, total, width = 24) => {
  if (!total) return '░'.repeat(width);
  const n = Math.round((value / total) * width);
  return '█'.repeat(n) + '░'.repeat(width - n);
};

const statusBadge = (days) => {
  if (days === null) return 'default';
  if (days <  30)   return 'success';
  if (days <  60)   return 'moved';
  if (days <  90)   return 'important';
  return 'removed';
};

// Lozenge appearances: default | inprogress | moved | new | removed | success
const statusLozenge = (days) => {
  if (days === null) return 'default';
  if (days <  30)   return 'success';
  if (days <  60)   return 'moved';
  if (days <  90)   return 'inprogress';
  return 'removed';
};

const CONFIDENCE = {
  high:   { label: 'High confidence',   badge: 'success'   },
  medium: { label: 'Medium confidence', badge: 'moved'     },
  low:    { label: 'Low confidence',    badge: 'important' },
  none:   { label: 'Unverified',        badge: 'default'   },
};

// ── sub-components ────────────────────────────────────────────────────────────

const StatCard = ({ label, value, sub, badgeAppearance }) => (
  <Stack space="space.100">
    <Text>{label}</Text>
    <Heading size="medium">{String(value ?? '—')}</Heading>
    {sub ? <Badge appearance={badgeAppearance ?? 'default'}>{sub}</Badge> : null}
  </Stack>
);

// ── filter config ─────────────────────────────────────────────────────────────

const FILTERS = [
  { key: 'all',      label: 'All',         test: () => true },
  { key: 'inactive', label: 'Inactive 30d+', test: (u) => !u.lastActive || u.daysInactive >= 30 },
  { key: 'severe',   label: 'Severe 60d+',   test: (u) => !u.lastActive || u.daysInactive >= 60 },
  { key: 'critical', label: 'Critical 90d+', test: (u) => !u.lastActive || u.daysInactive >= 90 },
  { key: 'nodata',   label: 'No data',       test: (u) => !u.lastActive },
];

const TABLE_HEAD = {
  cells: [
    { key: 'user',     content: 'User' },
    { key: 'licenses', content: 'Licenses' },
    { key: 'account',  content: '' },
  ],
};

// ── Settings view ─────────────────────────────────────────────────────────────

const PRODUCT_LABELS = [
  { key: 'jira-software',         label: 'Jira Software'           },
  { key: 'confluence',            label: 'Confluence'              },
  { key: 'jira-service-desk',     label: 'Jira Service Management' },
  { key: 'jira-customer-service', label: 'Jira Customer Service'   },
];

const SettingsView = ({ currentEmail, hasOrgKey, isConfigured, groupMappings, onSaved, onCancel }) => {
  const [email,          setEmail]          = useState(currentEmail || '');
  const [token,          setToken]          = useState('');
  const [orgApiKey,      setOrgApiKey]      = useState('');
  const [groups,         setGroups]         = useState(() => {
    const init = {};
    PRODUCT_LABELS.forEach(({ key }) => { init[key] = (groupMappings?.[key] ?? []).join(', '); });
    return init;
  });
  const [saving,         setSaving]         = useState(false);
  const [error,          setError]          = useState(null);
  const [loadingGroups,  setLoadingGroups]  = useState(false);
  const [detectSummary,  setDetectSummary]  = useState(null);

  const handleAutoDetect = async () => {
    setLoadingGroups(true);
    setError(null);
    setDetectSummary(null);
    try {
      const { mapping } = await invoke('autoDetectGroups');
      const newGroups = {};
      PRODUCT_LABELS.forEach(({ key }) => {
        newGroups[key] = (mapping[key] ?? []).join(', ');
      });
      setGroups(newGroups);
      const found = Object.entries(mapping).map(([k, v]) => `${k}: ${v.join(', ')}`);
      setDetectSummary(found.length
        ? `Detected ${found.length} product group(s). Review below and click Save.`
        : 'No product groups detected. Check your Jira group names in the fields below.');
    } catch (err) {
      setError('Auto-detect failed: ' + (err.message ?? 'Unknown error'));
    } finally {
      setLoadingGroups(false);
    }
  };

  const handleSave = async () => {
    if (!email.trim() || (!isConfigured && !token.trim())) {
      setError('Email is required. API token is required for first-time setup.');
      return;
    }
    const parsedGroups = {};
    PRODUCT_LABELS.forEach(({ key }) => {
      const val = groups[key]?.trim();
      if (val) parsedGroups[key] = val.split(',').map(s => s.trim()).filter(Boolean);
    });
    setSaving(true);
    setError(null);
    try {
      await invoke('saveConfig', {
        email:         email.trim(),
        token:         token.trim(),
        orgApiKey:     orgApiKey.trim(),
        groupMappings: parsedGroups,
      });
      onSaved();
    } catch (err) {
      setError(err.message ?? 'Failed to save credentials.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack space="space.300">
      <Box>
        <Heading size="large">Settings</Heading>
        <Text>
          Enter your Atlassian <Text as="strong">org-admin</Text> email and API token.
          These are stored securely in Forge Storage and used to disable inactive
          users via the Atlassian User Management API.
        </Text>
      </Box>

      {error && (
        <SectionMessage appearance="error" title="Error">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      <Stack space="space.200">
        <Stack space="space.050">
          <Label labelFor="admin-email">Admin Email</Label>
          <Textfield
            id="admin-email"
            name="admin-email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Stack>

        <Stack space="space.050">
          <Label labelFor="admin-token">
            {isConfigured ? 'API Token (saved — leave blank to keep)' : 'API Token (personal)'}
          </Label>
          <Textfield
            id="admin-token"
            name="admin-token"
            placeholder="ATATT3x…"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </Stack>

        <Stack space="space.050">
          <Label labelFor="org-api-key">
            {hasOrgKey
              ? 'Org API Key (saved — leave blank to keep)'
              : 'Org API Key (required for Last Active dates)'}
          </Label>
          <Textfield
            id="org-api-key"
            name="org-api-key"
            placeholder="Generate at admin.atlassian.com → Settings → API keys"
            type="password"
            value={orgApiKey}
            onChange={(e) => setOrgApiKey(e.target.value)}
          />
        </Stack>
      </Stack>

      <Box>
        <Heading size="small">License Group Mappings</Heading>
        <Text>
          For each product, enter the exact Jira group names (comma-separated) whose members hold
          that license. Leave blank to use auto-detection based on group name keywords.
          Example: <Text as="strong">jira-users-mysite, jira-software-users-mysite</Text>
        </Text>
      </Box>

      <Stack space="space.150">
        {PRODUCT_LABELS.map(({ key, label }) => (
          <Stack key={key} space="space.050">
            <Label labelFor={`grp-${key}`}>{label} groups</Label>
            <Textfield
              id={`grp-${key}`}
              name={`grp-${key}`}
              placeholder="e.g. jira-users-mysite, jira-software-users-mysite"
              value={groups[key]}
              onChange={(e) => setGroups(prev => ({ ...prev, [key]: e.target.value }))}
            />
          </Stack>
        ))}
      </Stack>

      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Button appearance="primary" onClick={handleAutoDetect} isLoading={loadingGroups}>
            Auto-detect groups from Jira
          </Button>
          <Text>Scans all Jira groups and fills the fields automatically.</Text>
        </Inline>
        {detectSummary && (
          <SectionMessage appearance={detectSummary.startsWith('No') ? 'warning' : 'confirmation'} title="Detection result">
            <Text>{detectSummary}</Text>
          </SectionMessage>
        )}
      </Stack>

      <Inline space="space.100">
        <Button appearance="primary" onClick={handleSave} isLoading={saving}>
          Save
        </Button>
        {onCancel && (
          <Button appearance="subtle" onClick={onCancel} isDisabled={saving}>
            Cancel
          </Button>
        )}
      </Inline>
    </Stack>
  );
};

// ── app ───────────────────────────────────────────────────────────────────────

const App = () => {
  const [view,          setView]          = useState('init');   // 'init'|'settings'|'dashboard'
  const [configEmail,   setConfigEmail]   = useState('');
  const [isConfigured,  setIsConfigured]  = useState(false);
  const [hasOrgKey,     setHasOrgKey]     = useState(false);
  const [groupMappings, setGroupMappings] = useState({});
  const [totalUsers,   setTotalUsers]   = useState(null);
  const [inactiveCount, setInactiveCount] = useState(0);
  const [users,        setUsers]        = useState([]);
  const [filter,      setFilter]      = useState('all');
  const [loading,     setLoading]     = useState(false);
  const [disablingId,      setDisablingId]      = useState(null);
  const [disablingLicense, setDisablingLicense] = useState(null);
  const [error,            setError]            = useState(null);
  const [success,          setSuccess]          = useState(null);
  const [lastRefreshed,    setLastRefreshed]    = useState(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const { stats, users } = await invoke('getDashboard');
      setTotalUsers(stats.totalUsers);
      setInactiveCount(stats.inactiveCount);
      setUsers(users);
      setLastRefreshed(new Date());
    } catch (err) {
      setError(err.message ?? 'Failed to load dashboard data.');
    } finally {
      setLoading(false);
    }
  }, []);

  const applyConfig = useCallback(({ configured, email, hasOrgKey, groupMappings }) => {
    setConfigEmail(email || '');
    setIsConfigured(!!configured);
    setHasOrgKey(!!hasOrgKey);
    setGroupMappings(groupMappings ?? {});
  }, []);

  useEffect(() => {
    invoke('getConfig')
      .then((cfg) => {
        applyConfig(cfg);
        if (cfg.configured) {
          setView('dashboard');
          loadDashboard();
        } else {
          setView('settings');
        }
      })
      .catch(() => setView('settings'));
  }, [loadDashboard, applyConfig]);

  const handleConfigSaved = useCallback(async () => {
    const cfg = await invoke('getConfig');
    applyConfig(cfg);
    setView('dashboard');
    loadDashboard();
  }, [loadDashboard, applyConfig]);

  const filterCounts = useMemo(() => {
    const counts = {};
    FILTERS.forEach(f => { counts[f.key] = users.filter(f.test).length; });
    return counts;
  }, [users]);

  const filteredUsers = useMemo(() => {
    const f = FILTERS.find(f => f.key === filter);
    return f ? users.filter(f.test) : users;
  }, [users, filter]);

  const chartValues = useMemo(() => {
    if (totalUsers === null) return null;
    const active   = totalUsers - inactiveCount;
    const mild     = inactiveCount - filterCounts.severe;
    const severe   = filterCounts.severe - filterCounts.critical;
    const critical = filterCounts.critical - filterCounts.nodata;
    const nodata   = filterCounts.nodata;
    return [active, mild, severe, critical, nodata];
  }, [totalUsers, inactiveCount, filterCounts]);

  const busy = !!disablingId || !!disablingLicense || loading;

  const runDisable = async (accountIds) => {
    const results   = await invoke('suspendUsers', { accountIds });
    const succeeded = results.filter(r => r.success).length;
    const failed    = results.filter(r => !r.success);
    if (succeeded)     setSuccess(`Suspended ${succeeded} account${succeeded > 1 ? 's' : ''}.`);
    if (failed.length) setError(failed.map(r => `${r.accountId}: ${r.error}`).join('\n'));
    await loadDashboard();
  };

  const handleDisableOne = async (accountId) => {
    setDisablingId(accountId);
    setError(null);
    setSuccess(null);
    try { await runDisable([accountId]); }
    finally { setDisablingId(null); }
  };

  const handleDisableLicense = async (accountId, productKey, siteId) => {
    const licKey = `${accountId}:${productKey}:${siteId}`;
    setDisablingLicense(licKey);
    setError(null);
    setSuccess(null);
    try {
      await invoke('disableLicense', { accountId, productKey, siteId });
      setSuccess(`License "${productKey}" revoked.`);
      await loadDashboard();
    } catch (err) {
      setError(err.message ?? 'Failed to revoke license.');
    } finally {
      setDisablingLicense(null);
    }
  };

  // ── initial loading ──────────────────────────────────────────────────────────
  if (view === 'init') {
    return (
      <Inline space="space.200" alignBlock="center">
        <Spinner size="medium" />
        <Text>Loading…</Text>
      </Inline>
    );
  }

  // ── settings view ────────────────────────────────────────────────────────────
  if (view === 'settings') {
    return (
      <SettingsView
        currentEmail={configEmail}
        hasOrgKey={hasOrgKey}
        isConfigured={isConfigured}
        groupMappings={groupMappings}
        onSaved={handleConfigSaved}
        onCancel={isConfigured ? () => setView('dashboard') : null}
      />
    );
  }

  // ── dashboard view ───────────────────────────────────────────────────────────
  return (
    <Stack space="space.400">

      {/* ── Header ── */}
      <Inline spread="space-between" alignBlock="center">
        <Stack space="space.050">
          <Heading size="large">User Activity Dashboard</Heading>
          <Text>
            {lastRefreshed
              ? `Updated ${lastRefreshed.toLocaleTimeString()} — refresh after changes made outside this app.`
              : 'Identifies accounts inactive on Jira, Confluence and JSM.'}
          </Text>
        </Stack>
        <Inline space="space.100">
          <Button appearance="primary" onClick={loadDashboard} isDisabled={busy} isLoading={loading}>
            Refresh
          </Button>
          <Button appearance="subtle" onClick={() => setView('settings')}>
            Settings
          </Button>
        </Inline>
      </Inline>

      {/* ── How detection works ── */}
      <SectionMessage appearance="info" title="How activity detection works">
        <Stack space="space.100">
          <Text>
            Inactivity is assessed using up to <Text as="strong">three data sources</Text>, each adding
            confidence to the result:
          </Text>
          <Text>
            <Text as="strong">1. Atlassian Org API</Text> — tracks logins across all org-managed products
            (Jira, Confluence, JSM). Most accurate. Gives <Text as="strong">High confidence</Text>.
            Trello and Bitbucket are not included.
          </Text>
          <Text>
            <Text as="strong">2. Jira JQL</Text> — finds the most recently updated issue the user
            was assigned to or reported. Used when Org API has no data. Gives <Text as="strong">Low confidence</Text> alone.
          </Text>
          <Text>
            <Text as="strong">3. Confluence</Text> — finds the user's most recently modified page or
            comment. Combined with JQL, gives <Text as="strong">Medium confidence</Text>.
          </Text>
          <Text>
            <Text as="strong">Unverified</Text> means no activity data was found in any source — the
            user may be genuinely inactive or may not have any Jira/Confluence history.
            License detection uses Jira group membership and is always current.
          </Text>
          <Text>
            <Text as="strong">⚠ Data freshness disclaimer:</Text> The Atlassian Org API updates
            last-active dates with a delay of up to <Text as="strong">2–6 hours</Text>. Simply
            logging into Confluence or Jira without editing content may not be reflected
            immediately. Dates shown are the most recent signal across all available sources at
            the time of the last refresh.
          </Text>
        </Stack>
      </SectionMessage>

      {/* ── Alerts ── */}
      {error && (
        <SectionMessage appearance="error" title="Error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {success && (
        <SectionMessage appearance="success" title="Done">
          <Text>{success}</Text>
        </SectionMessage>
      )}

      {loading ? (
        <Inline space="space.200" alignBlock="center">
          <Spinner size="medium" />
          <Text>Loading users — this may take a moment for large organisations…</Text>
        </Inline>
      ) : (
        <Stack space="space.400">

          {/* ── Stat cards ── */}
          {totalUsers !== null && (
            <Inline space="space.600">
              <StatCard label="Total Users" value={totalUsers} />
              <StatCard
                label="Active"
                value={totalUsers - inactiveCount}
                sub={pct(totalUsers - inactiveCount, totalUsers) + ' of org'}
                badgeAppearance="success"
              />
              <StatCard
                label="Inactive 30d+"
                value={inactiveCount}
                sub={pct(inactiveCount, totalUsers) + ' of org'}
                badgeAppearance="removed"
              />
              <StatCard
                label="Severe 60d+"
                value={filterCounts.severe}
                sub={pct(filterCounts.severe, inactiveCount) + ' of inactive'}
                badgeAppearance="important"
              />
              <StatCard
                label="Critical 90d+"
                value={filterCounts.critical}
                sub={pct(filterCounts.critical, inactiveCount) + ' of inactive'}
                badgeAppearance="removed"
              />
            </Inline>
          )}

          {/* ── Activity breakdown ── */}
          {chartValues && totalUsers > 0 && (
            <Box>
              <Heading size="small">Activity Breakdown</Heading>
              <Stack space="space.200">
                {[
                  { label: 'Active (< 30 days)',         value: chartValues[0], app: 'success' },
                  { label: 'Mild inactive (30–59 days)', value: chartValues[1], app: 'default' },
                  { label: 'Severe (60–89 days)',        value: chartValues[2], app: 'default' },
                  { label: 'Critical (90+ days)',        value: chartValues[3], app: 'default' },
                  { label: 'No activity data',           value: chartValues[4], app: 'default' },
                ].map(({ label, value, app }) => (
                  <Stack key={label} space="space.050">
                    <Inline spread="space-between" alignBlock="center">
                      <Text>{label}</Text>
                      <Text><Text as="strong">{value}</Text> · {pct(value, totalUsers)}</Text>
                    </Inline>
                    <ProgressBar value={totalUsers ? value / totalUsers : 0} appearance={app} />
                  </Stack>
                ))}
              </Stack>
            </Box>
          )}

          {/* ── User table ── */}
          {users.length === 0 ? (
            <EmptyState
              header="All users are active"
              description="No accounts have been inactive for 30 days or more."
              primaryAction={
                <Button appearance="primary" onClick={loadDashboard}>Refresh</Button>
              }
            />
          ) : (
            <Stack space="space.200">

              <Inline space="space.100">
                {FILTERS.map(f => (
                  <Button
                    key={f.key}
                    appearance={filter === f.key ? 'primary' : 'subtle'}
                    onClick={() => setFilter(f.key)}
                  >
                    {f.label} ({filterCounts[f.key]})
                  </Button>
                ))}
              </Inline>

              {filteredUsers.length === 0 ? (
                <Text>No users match this filter.</Text>
              ) : (
                <DynamicTable
                  head={TABLE_HEAD}
                  rows={filteredUsers.map((user) => {
                    const _raw = user.products?.length
                      ? Math.max(...user.products.map(p => p.daysInactive ?? -1))
                      : user.daysInactive;
                    const worstDays = (_raw === null || _raw < 0) ? null : _raw;
                    return {
                      key: user.accountId,
                      cells: [
                        {
                          key: 'user',
                          content: (
                            <Stack space="space.075">
                              <Text><Text as="strong">{user.displayName}</Text></Text>
                              <Text>{user.emailAddress || '—'}</Text>
                              <Text>Last seen: <Text as="strong">{formatDate(user.lastActive)}</Text></Text>
                              {user.jiraLastActive && (
                                <Text>Jira: <Text as="strong">{formatDate(user.jiraLastActive)}</Text></Text>
                              )}
                              {user.confluenceLastActive && (
                                <Text>Confluence: <Text as="strong">{formatDate(user.confluenceLastActive)}</Text></Text>
                              )}
                              <Inline space="space.075" alignBlock="center">
                                <Lozenge appearance={statusLozenge(worstDays)}>
                                  {worstDays === null ? 'No data' : `${worstDays}d inactive`}
                                </Lozenge>
                                <Badge appearance={(CONFIDENCE[user.confidence] ?? CONFIDENCE.none).badge}>
                                  {(CONFIDENCE[user.confidence] ?? CONFIDENCE.none).label}
                                </Badge>
                              </Inline>
                            </Stack>
                          ),
                        },
                        {
                          key: 'licenses',
                          content: user.products?.length ? (
                            <Stack space="space.200">
                              {user.products.map(p => {
                                const licKey = `${user.accountId}:${p.key}:${p.siteId}`;
                                return (
                                  <Inline key={licKey} space="space.150" alignBlock="center">
                                    <Stack space="space.050">
                                      <Inline space="space.075" alignBlock="center">
                                        <Text><Text as="strong">{p.name}</Text></Text>
                                        <Lozenge appearance={statusLozenge(p.daysInactive)}>
                                          {p.daysInactive !== null ? `${p.daysInactive}d` : 'no data'}
                                        </Lozenge>
                                      </Inline>
                                      <Text>Last login: <Text as="strong">{formatDate(p.lastActive)}</Text></Text>
                                      {p.url ? <Text>{p.url}</Text> : null}
                                    </Stack>
                                    <Button
                                      appearance="warning"
                                      onClick={() => handleDisableLicense(user.accountId, p.key, p.siteId)}
                                      isDisabled={busy}
                                      isLoading={disablingLicense === licKey}
                                    >
                                      Revoke
                                    </Button>
                                  </Inline>
                                );
                              })}
                            </Stack>
                          ) : <Text>—</Text>,
                        },
                        {
                          key: 'account',
                          content: (
                            <Button
                              appearance="danger"
                              onClick={() => handleDisableOne(user.accountId)}
                              isDisabled={busy}
                              isLoading={disablingId === user.accountId}
                            >
                              Suspend Account
                            </Button>
                          ),
                        },
                      ],
                    };
                  })}
                />
              )}

            </Stack>
          )}

          {/* ── Footer ── */}
          <Box>
            <Text>Roberto's Private Assassin — Created by <Text as="strong">Bogdan Radu</Text></Text>
          </Box>

        </Stack>
      )}

    </Stack>
  );
};

ForgeReconciler.render(<App />);
