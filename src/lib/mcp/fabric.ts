import { Prisma } from '@prisma/client'
import {
  arrayMatch,
  matches,
  pathFields,
  subnetContains,
  where,
  type Fields,
} from './object-filters'
import type { ObjectInput, Rule } from './objects'

const { sql, empty, join } = Prisma
const host = { apicId: sql`h.id`, apic: sql`h.name` }
const subnets = sql`jsonb_array_elements(b.subnets) subnet`

export function bridgeDomains(a: ObjectInput, details: boolean) {
  const fields: Fields = {
    ...host,
    id: sql`b.id`,
    name: sql`b.name`,
    tenant: sql`b.tenant`,
    vrf: sql`b.vrf`,
    routing: sql`CASE b."unicastRoute" WHEN true THEN 'yes' WHEN false THEN 'no' END`,
    l3Out: arrayMatch(sql`b."l3Outs"`),
    subnet: (r) => sql`EXISTS(SELECT 1 FROM ${subnets} WHERE ${matches(sql`(subnet->>'ip')`, r)})`,
    containsIp: (r) => sql`EXISTS(SELECT 1 FROM ${subnets} WHERE ${subnetContains(r.value)})`,
  }
  const ips = [...(a.filters?.and ?? []), ...(a.filters?.or ?? [])]
    .filter((r) => r.field === 'containsIp' && r.operator !== 'neq')
    .map((r) => r.value)
  if (a.containsIp) ips.push(a.containsIp)
  const text = sql`concat_ws(chr(31),h.name,b.name,b.tenant,b.description,b.vrf,array_to_string(b."l3Outs",','), (SELECT string_agg(subnet->>'ip',',') FROM ${subnets}))`
  return sql`SELECT b.id,h.id AS "apicId",h.name apic,b.tenant,b.name,b.vrf,b."unicastRoute",
    (SELECT count(*) FROM bd_epg_relation r WHERE r."bdId"=b.id) AS "knownEpgs",
    (SELECT count(r."epgId") FROM bd_epg_relation r WHERE r."bdId"=b.id) AS "resolvedEpgs"
    ${ips.length ? sql`,ARRAY(SELECT subnet->>'ip' FROM ${subnets} WHERE ${join(ips.map(subnetContains), ' OR ')}) AS "matchedSubnets"` : empty}
    ${
      details
        ? sql`,b.description,b.subnets,b."l3Outs",b."arpFlood",b."ipLearning",b."limitIpLearnToSubnets",
      b."unkMacUcastAct",b."unkMcastAct",b."multiDstPktAct"`
        : empty
    }
    FROM bd_snapshot b JOIN apic_host h ON h.id=b."apicHostId"
    WHERE ${where(a, fields, text)}`
}

const contractRoles = sql`(SELECT unnest(e."providedContracts") AS contract,'provider' AS role
  UNION ALL SELECT unnest(e."consumedContracts"),'consumer') cr`

function isContractRule(rule: Rule) {
  return (rule.field === 'role' || rule.field === 'contract') && rule.operator !== 'neq'
}

function contractMatches(a: ObjectInput, extra?: Rule) {
  // Contract names are all that the collector persists. Never cross APICs
  // or infer shared contract ownership from a name.
  const tests: Prisma.Sql[] = []
  const rules = (a.filters?.and ?? []).filter(isContractRule)
  if (extra) rules.push(extra)
  for (const r of rules)
    tests.push(matches(r.field === 'contract' ? sql`cr.contract` : sql`cr.role`, r))
  if (a.contract) tests.push(sql`lower(cr.contract)=lower(${String(a.contract)})`)
  if (a.role) tests.push(sql`cr.role=${String(a.role)}`)
  if (a.peerOf)
    tests.push(sql`EXISTS(SELECT 1 FROM epg_snapshot origin
    WHERE origin.id=${String(a.peerOf)} AND origin."apicHostId"=h.id AND origin.id<>e.id
    AND cr.contract=ANY(CASE WHEN cr.role='provider' THEN origin."consumedContracts" ELSE origin."providedContracts" END))`)
  return sql`SELECT DISTINCT cr.contract,cr.role FROM ${contractRoles} WHERE ${tests.length ? join(tests, ' AND ') : sql`true`}`
}

export function epgs(a: ObjectInput, kind: 'search' | 'details' | 'bindings') {
  const bindings = kind === 'bindings'
  const members = kind === 'search' && !!a.bdId
  const fields: Fields = {
    ...host,
    ...pathFields,
    id: sql`e.id`,
    epgId: sql`e.id`,
    bdId: sql`b.id`,
    name: sql`coalesce(e.name,r.name)`,
    tenant: sql`coalesce(e.tenant,r.tenant)`,
    appProfile: sql`coalesce(e."appProfile",r."appProfile")`,
    bridgeDomain: sql`coalesce(b.name,e."bridgeDomain")`,
    contract: (rule) =>
      rule.operator === 'neq'
        ? arrayMatch(sql`e."providedContracts"||e."consumedContracts"`)(rule)
        : sql`EXISTS(${contractMatches(a, rule)})`,
    role: (rule) =>
      rule.operator === 'neq'
        ? sql`EXISTS(SELECT 1 FROM ${contractRoles} WHERE ${matches(sql`cr.role`, rule)})`
        : sql`EXISTS(${contractMatches(a, rule)})`,
  }
  const text = sql`concat_ws(chr(31),h.name,coalesce(e.name,r.name),coalesce(e.tenant,r.tenant),
    coalesce(e."appProfile",r."appProfile"),e.description,b.name,e."bridgeDomain",
    array_to_string(e."providedContracts",','),array_to_string(e."consumedContracts",',')
    ${bindings ? sql`,p.node,p.pod,p.encap,CASE WHEN p."pathType"<>'unknown' THEN p.port END` : empty})`
  const { contract, role, ...filters } = a
  const contracts = contract || role || a.peerOf || a.filters?.and?.some(isContractRule)
  if (filters.filters?.and)
    filters.filters = {
      ...filters.filters,
      and: filters.filters.and.filter((r) => !isContractRule(r)),
    }
  return sql`SELECT h.id AS "apicId",h.name apic,coalesce(e.tenant,r.tenant) tenant,
    coalesce(e.name,r.name) AS name,coalesce(e."appProfile",r."appProfile") AS "appProfile",
    b.id AS "bdId",b.tenant AS "bdTenant",coalesce(b.name,e."bridgeDomain") AS "bridgeDomain",
    e."bridgeDomainState",e.id IS NOT NULL AS resolved,
    ${
      bindings
        ? sql`p.id,e.id AS "epgId",p.pod,string_to_array(p.node,'-') AS leaves,p."pathType",
      CASE WHEN p."pathType"<>'unknown' THEN p.port END AS port,p.encap,p.mode`
        : sql`e.id,coalesce(e.id,r.id) AS "_order",
      CASE WHEN e.id IS NOT NULL THEN (SELECT count(*) FROM epg_path_binding p WHERE p."epgId"=e.id) END AS "staticBindings",
      CASE WHEN e.id IS NOT NULL THEN (SELECT count(DISTINCT regexp_replace(lower(x.mac),'[^a-f0-9]','','g')) FROM endpoint x WHERE x."apicHostId"=e."apicHostId" AND x."epgId"=e.id AND x."isActive") END AS "activeMacs",
      CASE WHEN e.id IS NOT NULL THEN (SELECT count(*) FROM endpoint x WHERE x."apicHostId"=e."apicHostId" AND x."epgId"=e.id AND x."isActive") END AS "activePlacements"`
    }
    ${
      kind === 'details'
        ? sql`,e.description,e."pcTag",e."preferredGroup",e.isolation,e."providedContracts",e."consumedContracts",
      ARRAY(SELECT d FROM unnest(e.domains) d WHERE d NOT LIKE 'uni/%' AND d NOT LIKE 'topology/%') AS domains`
        : empty
    }
    ${contracts ? sql`,cm.matches AS "contractMatches",false AS "contractIdentityVerified"` : empty}
    FROM ${
      members
        ? sql`bd_epg_relation r LEFT JOIN epg_snapshot e ON r."epgId"=e.id JOIN apic_host h ON h.id=r."apicHostId"`
        : sql`epg_snapshot e JOIN apic_host h ON h.id=e."apicHostId" LEFT JOIN bd_epg_relation r ON r."epgId"=e.id`
    }
    LEFT JOIN bd_snapshot b ON b.id=r."bdId"
    ${bindings ? sql`JOIN epg_path_binding p ON p."epgId"=e.id AND p."apicHostId"=h.id` : empty}
    ${contracts ? sql`JOIN LATERAL (SELECT jsonb_agg(m) matches FROM (${contractMatches(a)}) m) cm ON cm.matches IS NOT NULL` : empty}
    WHERE ${where(filters, fields, text, !bindings)}`
}
