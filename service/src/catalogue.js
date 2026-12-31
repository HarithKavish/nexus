// What an agent can be given, in plain words. A grant names one of these and the resources it
// covers. Nothing outside this list is possible, whatever the platform's own credential allows.
//
// Two ways a permission is used:
//   token  GitHub can issue a short-lived token limited to named repositories and permissions,
//          so Nexus hands that out.
//   calls  The other platforms cannot narrow a token, so their token never leaves Nexus: the
//          agent sends its request here and Nexus makes it, if a rule below allows it.
//
// In a rule, the capture group is the resource (an account, zone, project). A rule with no
// group reads across everything, so it needs a grant on all resources (*).

const gh = (permission, level, label, strong = false) => ({ permission, level, label, strong });
const call = (label, rules, strong = false) => ({ label, rules, strong });

export const CATALOGUE = {
  github: {
    name: 'GitHub', mode: 'token', resource: 'repositories, as owner/name or owner/*',
    capabilities: {
      'contents:read': gh('contents', 'read', 'Read code'),
      'contents:write': gh('contents', 'write', 'Push code and branches', true),
      'pull_requests:read': gh('pull_requests', 'read', 'Read pull requests'),
      'pull_requests:write': gh('pull_requests', 'write', 'Open and update pull requests'),
      'issues:read': gh('issues', 'read', 'Read issues'),
      'issues:write': gh('issues', 'write', 'Open and update issues'),
      'actions:read': gh('actions', 'read', 'Read workflow runs'),
      'actions:write': gh('actions', 'write', 'Start and stop workflow runs', true),
      'checks:read': gh('checks', 'read', 'Read check results'),
      'statuses:write': gh('statuses', 'write', 'Report check results', true),
      'workflows:write': gh('workflows', 'write', 'Change workflow files', true),
      'administration:write': gh('administration', 'write', 'Change repository settings and runners', true),
    },
  },
  cloudflare: {
    name: 'Cloudflare', mode: 'calls', resource: 'account or zone IDs', base: 'https://api.cloudflare.com/client/v4',
    capabilities: {
      'accounts:read': call('List accounts', [['GET', /^\/accounts$/], ['GET', /^\/accounts\/([^/]+)$/]]),
      'workers:read': call('Read Workers', [['GET', /^\/accounts\/([^/]+)\/workers\/scripts$/], ['GET', /^\/accounts\/([^/]+)\/workers\/scripts\/[^/]+\/(?:settings|deployments|versions)$/]]),
      'storage:read': call('List databases, buckets and namespaces', [['GET', /^\/accounts\/([^/]+)\/(?:d1\/database|r2\/buckets|storage\/kv\/namespaces)$/]]),
      'pages:read': call('Read Pages projects', [['GET', /^\/accounts\/([^/]+)\/pages\/projects$/]]),
      'd1:query': call('Run any query on D1 databases, including changes', [['POST', /^\/accounts\/([^/]+)\/d1\/database\/[^/]+\/query$/]], true),
      'dns:read': call('Read domains and DNS records', [['GET', /^\/zones$/], ['GET', /^\/zones\/([^/]+)$/], ['GET', /^\/zones\/([^/]+)\/dns_records(?:\/[^/]+)?$/]]),
      'dns:write': call('Add, change and delete DNS records', [['POST', /^\/zones\/([^/]+)\/dns_records$/], ['PUT', /^\/zones\/([^/]+)\/dns_records\/[^/]+$/], ['PATCH', /^\/zones\/([^/]+)\/dns_records\/[^/]+$/], ['DELETE', /^\/zones\/([^/]+)\/dns_records\/[^/]+$/]], true),
    },
  },
  vercel: {
    name: 'Vercel', mode: 'calls', resource: 'project IDs or names', base: 'https://api.vercel.com',
    capabilities: {
      'projects:read': call('Read projects and their domains', [['GET', /^\/v\d+\/projects$/], ['GET', /^\/v\d+\/projects\/([^/]+)$/], ['GET', /^\/v\d+\/projects\/([^/]+)\/domains$/]]),
      'deployments:read': call('Read deployments', [['GET', /^\/v\d+\/deployments$/], ['GET', /^\/v\d+\/deployments\/[^/]+$/]]),
      'env_names:read': call('List environment variable names, never values', [['GET', /^\/v\d+\/projects\/([^/]+)\/env$/]]),
    },
  },
  neon: {
    name: 'Neon', mode: 'calls', resource: 'project IDs', base: 'https://console.neon.tech/api/v2',
    capabilities: {
      'projects:read': call('Read projects, branches and usage', [['GET', /^\/projects$/], ['GET', /^\/projects\/([^/]+)$/], ['GET', /^\/projects\/([^/]+)\/(?:branches|endpoints|operations)$/]]),
    },
  },
  atlas: {
    name: 'MongoDB Atlas', mode: 'calls', resource: 'project IDs', base: 'https://cloud.mongodb.com/api/atlas/v2',
    capabilities: {
      'projects:read': call('Read projects', [['GET', /^\/groups$/], ['GET', /^\/groups\/([^/]+)$/]]),
      'clusters:read': call('Read clusters', [['GET', /^\/groups\/([^/]+)\/clusters(?:\/[^/]+)?$/]]),
      'access:read': call('Read network access and database users', [['GET', /^\/groups\/([^/]+)\/(?:accessList|databaseUsers)$/]]),
    },
  },
};

export const provider = (id) => (Object.hasOwn(CATALOGUE, id) ? CATALOGUE[id] : null);
export const capability = (id, cap) => {
  const p = provider(id);
  return p && Object.hasOwn(p.capabilities, cap) ? p.capabilities[cap] : null;
};

/** Does this list of resources cover this one? `null` means "everything", which only * covers. */
export function covers(resources, wanted) {
  if (resources.includes('*')) return true;
  if (wanted === null) return false;
  const w = wanted.toLowerCase();
  return resources.some((r) => {
    const s = r.toLowerCase();
    return s === w || (s.endsWith('/*') && w.startsWith(s.slice(0, -1)));
  });
}

/** A platform path that means exactly what it says: no dot segments, encoding or doubled slashes. */
export function plainPath(path) {
  return /^(?:\/[A-Za-z0-9._~:@-]+)+$/.test(path) && !path.split('/').some((s) => s === '.' || s === '..');
}

/** Does this grant allow this call? */
export function allowsCall(grant, providerId, method, path) {
  const cap = capability(providerId, grant.capability);
  if (!cap?.rules || !plainPath(path)) return false;
  return cap.rules.some(([m, re]) => {
    const hit = m === method && re.exec(path);
    return !!hit && covers(grant.resources, hit[1] ?? null);
  });
}

/** Does this grant allow this GitHub permission on this repository? Write includes read. */
export function allowsPermission(grant, permission, level, repository) {
  const cap = capability('github', grant.capability);
  return !!cap && cap.permission === permission && (cap.level === 'write' || level === 'read') && covers(grant.resources, repository);
}
