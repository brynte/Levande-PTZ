/**
 * Easier setup: find cameras on the networks, the network check, profiles, the language and how
 * to set up a hardware panel for a camera's address.
 */
import type { Found } from '../main/discover.js'
import type { Diagnosis } from '../main/support/diagnose.js'
import type { NetworkStatus } from '../main/network.js'
import type { ProfileInfo } from '../main/profiles.js'
import type { Settings } from '../main/settings.js'

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const api = () => window.api

export interface DiscoveryContext {
	settings(): Settings
	networkStatus(): NetworkStatus
	localAddresses(): { address: string; name: string }[]
	defaultPorts(): Record<string, number>
	/** The camera view, for a camera just added */
	showCamera(cameraId: string): void
	showDiscovery(): void
}

let ctx: DiscoveryContext

const KIND_NAMES: Record<string, string> = {
	'sony-udp': 'Sony VISCA over IP',
	udp: 'VISCA over UDP',
	tcp: 'VISCA over TCP',
	canon: 'Canon XC',
	hikvision: 'Hikvision',
	panasonic: 'Panasonic AW',
	hanwha: 'Hanwha',
	onvif: 'ONVIF',
}

let found: Found[] = []
let searched = false
let searching = false
const checks = new Map<string, Diagnosis | 'checking'>()

function cell(row: HTMLTableRowElement, text: string, className = ''): HTMLTableCellElement {
	const c = row.insertCell()
	c.textContent = text
	if (className) c.className = className
	return c
}

function renderFound(): void {
	const s = ctx.settings()
	const tbody = $<HTMLTableSectionElement>('#found-rows')
	tbody.replaceChildren()
	for (const f of found) {
		const row = tbody.insertRow()
		cell(row, f.host)
		cell(row, f.name || '–')
		cell(row, [f.maker, f.model].filter(Boolean).join(' ') || '–')
		cell(row, KIND_NAMES[f.kind] ?? f.kind)
		const action = row.insertCell()
		const existing = s.cameras.find((c) => c.host === f.host)
		if (existing) {
			const open = document.createElement('button')
			open.className = 'button secondary small'
			open.textContent = `Added as ${existing.name}`
			open.addEventListener('click', () => ctx.showCamera(existing.id))
			action.append(open)
		} else {
			const add = document.createElement('button')
			add.className = 'button small'
			add.textContent = 'Add'
			add.addEventListener('click', async () => {
				const port = f.via === 'onvif' && f.kind === 'onvif' && f.port ? f.port : ctx.defaultPorts()[f.kind]
				const next = (await api().addCamera({
					name: f.name || `${f.maker || 'Camera'} ${f.host.split('.').at(-1)}`,
					kind: f.kind,
					host: f.host,
					port,
				})) as Settings
				renderFound()
				if (next.activeCameraId) ctx.showCamera(next.activeCameraId)
			})
			action.append(add)
		}
	}
	$('#find-status').textContent = searching
		? 'Searching…'
		: found.length
			? `${found.length} found.`
			: searched
				? 'No cameras answered. Check that this Mac is on the camera network, or add a camera by hand.'
				: 'Nothing found yet. Search, or add a camera by hand.'
}

function renderNetwork(): void {
	const s = ctx.settings()
	const status = ctx.networkStatus()
	$('#mac-networks').replaceChildren(
		...status.networks.map((n) => {
			const li = document.createElement('li')
			li.textContent = `${n.name} (${n.id}): ${n.address} / ${n.netmask}`
			return li
		}),
	)
	const local = new Set(ctx.localAddresses().map((a) => a.address))
	const warnings: string[] = []
	const hosts = new Map<string, string[]>()
	const tbody = $<HTMLTableSectionElement>('#network-rows')
	tbody.replaceChildren()
	for (const camera of s.cameras) {
		const row = tbody.insertRow()
		cell(row, camera.name)
		const host = camera.host?.trim() ?? ''
		cell(row, host || camera.serialPath || '–')
		const network = status.cameras[camera.id]
		cell(row, network ? `${network.name} (${network.address})` : host ? 'none of them' : '–', network ? '' : 'bad')
		const panel = s.panels[camera.id] ?? ''
		cell(
			row,
			panel ? `${panel}${local.has(panel) ? '' : ' (not on this Mac)'}` : '–',
			panel && !local.has(panel) ? 'bad' : '',
		)
		const check = checks.get(camera.id)
		const result = cell(
			row,
			check === 'checking' ? 'Checking…' : check ? check.summary : '',
			check && check !== 'checking' ? (check.checks.some((c) => c.state === 'fail') ? 'bad' : 'good') : '',
		)
		result.classList.add('wrap')

		if (host) hosts.set(host, [...(hosts.get(host) ?? []), camera.name])
		if (host && /^\d+\.\d+\.\d+\.\d+$/.test(host) && !network)
			warnings.push(
				`${camera.name} (${host}) is on none of this Mac's networks: check the cable or the camera's address.`,
			)
		if (local.has(host)) warnings.push(`${camera.name} has this Mac's own address (${host}).`)
		if (panel && !local.has(panel))
			warnings.push(`${camera.name}'s panel address ${panel} is not on this Mac now, so no panel can reach it.`)
		if (network && /wi-?fi/i.test(network.name))
			warnings.push(`${camera.name} is reached over Wi-Fi: a cable is steadier for control.`)
	}
	for (const [host, names] of hosts)
		if (names.length > 1) warnings.push(`${names.join(' and ')} have the same address, ${host}.`)
	$('#network-warnings').replaceChildren(
		...(warnings.length ? warnings : ['No problems found.']).map((w) => {
			const li = document.createElement('li')
			li.textContent = w
			li.className = warnings.length ? 'bad' : 'good'
			return li
		}),
	)
}

export function renderDiscovery(): void {
	renderFound()
	renderNetwork()
}

// --- Profiles ---------------------------------------------------------------------------------

let profiles: ProfileInfo[] = []

function renderProfileList(): void {
	const list = $('#profile-list')
	list.replaceChildren(
		...profiles.map((p) => {
			const li = document.createElement('li')
			const name = document.createElement('strong')
			name.textContent = p.name
			const info = document.createElement('span')
			info.className = 'muted'
			info.textContent = `${p.cameras} cameras · saved ${new Date(p.savedAt).toLocaleString('sv-SE').slice(0, 16)}`
			const load = document.createElement('button')
			load.className = 'button small'
			load.textContent = 'Load'
			load.addEventListener('click', async () => {
				if (!confirm(`Load ${p.name}? The cameras and their settings are replaced by the profile's.`)) return
				const r = (await api().call('profile:load', p.id)) as { error?: string }
				$('#profile-detail').textContent = r.error ?? `${p.name} loaded.`
			})
			const remove = document.createElement('button')
			remove.className = 'button danger small'
			remove.textContent = 'Delete'
			remove.addEventListener('click', async () => {
				if (!confirm(`Delete the profile ${p.name}?`)) return
				profiles = (await api().call('profile:remove', p.id)) as ProfileInfo[]
				renderProfileList()
			})
			li.append(name, info, load, remove)
			return li
		}),
	)
	if (!profiles.length) {
		const li = document.createElement('li')
		li.className = 'muted'
		li.textContent = 'No profiles saved yet.'
		list.append(li)
	}
}

export async function refreshProfiles(): Promise<void> {
	profiles = (await api().call('profile:list')) as ProfileInfo[]
	renderProfileList()
}

export function renderLanguage(): void {
	const select = $<HTMLSelectElement>('#language')
	if (document.activeElement !== select) select.value = ctx.settings().ui.language
}

// --- Panel help -------------------------------------------------------------------------------

/** How to point each kind of hardware panel at a camera's panel address */
export function renderPanelHelp(address: string): void {
	const help = $<HTMLDetailsElement>('#camera-panel-help')
	help.hidden = !address
	if (!address) return
	const body = $('#camera-panel-help-body')
	if (body.dataset.address === address) return
	body.dataset.address = address
	const steps: [string, string[]][] = [
		[
			'Panasonic AW-RP60, AW-RP150, AW-RP120',
			[
				'Menu (or the panel’s web page): Camera › IP Setting (Camera Select › Camera IP on some).',
				'Pick a free camera button, e.g. CAM 1.',
				`IP address: ${address}, port 80, connection AW / IP.`,
				'Save, then press that camera button: the camera view here says "Controlled from …".',
			],
		],
		[
			'Canon RC-IP100',
			[
				'Menu: Camera › Camera registration (Register camera).',
				'Pick a free camera number.',
				`Protocol XC, IP address ${address}, port 80, no user name or password.`,
				'Select that camera on the panel.',
			],
		],
		[
			'Sony RM-IP500, RM-IP10',
			[
				'Menu: Camera › Camera settings (Assign).',
				'Pick a free camera button.',
				`Protocol VISCA over IP, IP address ${address}, port 52381.`,
				'Select that camera on the panel.',
			],
		],
	]
	body.replaceChildren(
		...steps.map(([title, lines]) => {
			const block = document.createElement('div')
			block.className = 'help-block'
			const h = document.createElement('h4')
			h.textContent = title
			const ol = document.createElement('ol')
			ol.append(
				...lines.map((line) => {
					const li = document.createElement('li')
					li.textContent = line
					return li
				}),
			)
			block.append(h, ol)
			return block
		}),
		Object.assign(document.createElement('p'), {
			className: 'hint',
			textContent:
				'The panel and this Mac must be on the same network. Each camera has its own address, so a panel with several cameras gets one address per camera button.',
		}),
	)
}

// --- Setup -------------------------------------------------------------------------------------

export function setupDiscovery(context: DiscoveryContext): void {
	ctx = context
	$('#open-discovery').addEventListener('click', () => ctx.showDiscovery())
	$('#find-all').addEventListener('click', async () => {
		searching = true
		renderFound()
		try {
			found = (await api().call('discover:all')) as Found[]
		} finally {
			searching = false
			searched = true
			renderFound()
		}
	})
	$('#check-all').addEventListener('click', async () => {
		const cameras = ctx.settings().cameras
		for (const c of cameras) checks.set(c.id, 'checking')
		renderNetwork()
		await Promise.all(
			cameras.map(async (c) => {
				const d = (await api().call('support:diagnose', c.id)) as Diagnosis | undefined
				if (d) checks.set(c.id, d)
				else checks.delete(c.id)
				renderNetwork()
			}),
		)
	})
	$<HTMLFormElement>('#profile-form').addEventListener('submit', async (e) => {
		e.preventDefault()
		const input = $<HTMLInputElement>('#profile-name')
		const r = (await api().call('profile:save', input.value)) as { profiles?: ProfileInfo[]; error?: string }
		if (r.error) $('#profile-detail').textContent = r.error
		else {
			profiles = r.profiles ?? []
			$('#profile-detail').textContent = `Saved as ${input.value.trim()}.`
			input.value = ''
			renderProfileList()
		}
	})
	$<HTMLSelectElement>('#language').addEventListener(
		'change',
		(e) => void api().call('ui:save', { language: (e.target as HTMLSelectElement).value }),
	)
	void refreshProfiles()
}
