// Checks the full npm packument (including `time` tombstones) to verify a version number can still be published.

export type Packument = {
  versions?: Record<string, unknown>
  time?: Record<string, string>
}

/** Decide whether a package version can be published, skipped, or must be refused due to a prior tombstone. */
export const decide = (packument: Packument | null, version: string): { action: 'publish' | 'skip' | 'refuse', reason: string } => {
  if (!packument) return { action: 'publish', reason: 'the registry serves no package under this name yet' }
  if (packument.versions?.[version]) return { action: 'skip', reason: `${version} is already published` }
  if (packument.time?.[version]) {
    return {
      action: 'refuse',
      reason: `${version} was published on ${packument.time[version]} and unpublished. npm reserves the version forever; bump version first.`,
    }
  }
  return { action: 'publish', reason: `${version} has never been used` }
}

/** Fetch the full registry packument JSON, or null when the package has never been published. */
export const fetchPackument = async (name: string): Promise<Packument | null> => {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`)
  if (response.status === 404) return null
  if (!response.ok) throw Error(`registry answered ${response.status} for ${name}`)
  return response.json() as Promise<Packument>
}

if (process.argv[1]?.endsWith('npm-version-gate.ts')) {
  const [name, version] = process.argv.slice(2)
  if (!name || !version) {
    console.error('usage: npm-version-gate.ts <package name> <version>')
    process.exit(1)
  }
  const { action, reason } = decide(await fetchPackument(name), version)
  console.error(`${name} ${version}: ${action}, ${reason}`)
  if (action === 'refuse') process.exit(1)
  console.log(`changed=${action === 'publish'}`)
}
