/**
 * Swedish over the window: every text the page shows, as it is drawn, is looked up here, whole
 * strings first and then patterns for texts with names and numbers in them. English is the
 * source; switching language reloads the window.
 */

const EXACT: Record<string, string> = {
	// Sidebar
	Cameras: 'Kameror',
	'Add camera': 'Lägg till kamera',
	'Find cameras': 'Hitta kameror',
	Multiview: 'Multiview',
	Scenes: 'Scener',
	'Edit scenes': 'Redigera scener',
	Controllers: 'Kontroller',
	'Gamepads appear after you press one of their buttons. DJI controllers connect over the USB-C port on the bottom.':
		'Handkontroller dyker upp när du trycker på en knapp. DJI-kontroller ansluts med USB-C-porten på undersidan.',
	Settings: 'Inställningar',
	'Based on PTZ Pilot by': 'Bygger på PTZ Pilot av',
	'None yet': 'Inga än',
	'no camera': 'ingen kamera',

	// Camera view
	Live: 'Live',
	'Live · locked': 'Live · låst',
	Lock: 'Lås',
	Unlock: 'Lås upp',
	Locked: 'Låst',
	'Locked: nothing moves this camera': 'Låst: inget flyttar den här kameran',
	'Keep every controller off this camera': 'Håll alla kontroller borta från den här kameran',
	'All VISCA functions…': 'Alla VISCA-funktioner…',
	Presets: 'Presets',
	Store: 'Spara',
	Home: 'Home',
	'One-push AF': 'One-push AF',
	'AF on': 'AF på',
	'AF off': 'AF av',
	Movement: 'Rörelse',
	'Hold to move, or use the arrow keys': 'Håll nere för att röra, eller använd piltangenterna',
	Speed: 'Fart',
	Tele: 'Tele',
	Zoom: 'Zoom',
	Wide: 'Vid',
	Far: 'Långt',
	Focus: 'Fokus',
	Near: 'Nära',
	'Pan and tilt': 'Panorering och tilt',
	'Exposure and colour': 'Exponering och färg',
	Iris: 'Iris',
	Close: 'Stäng',
	Open: 'Öppna',
	Auto: 'Auto',
	Manual: 'Manuell',
	Gain: 'Gain',
	Shutter: 'Slutare',
	Slower: 'Långsammare',
	Faster: 'Snabbare',
	Exposure: 'Exponering',
	'Full auto': 'Helauto',
	'Iris priority': 'Irisprioritet',
	'Shutter priority': 'Slutarprioritet',
	'White balance': 'Vitbalans',
	'Indoor 3200 K': 'Inomhus 3200 K',
	'Outdoor 5600 K': 'Utomhus 5600 K',
	'One push': 'One push',
	'Set white now': 'Läs av vitt nu',
	'Panasonic: iris only': 'Panasonic: bara iris',
	Connection: 'Anslutning',
	'Check connection': 'Kontrollera anslutningen',
	"Checks the network, macOS's permission, the port and whether the camera answers.":
		'Kontrollerar nätverket, macOS-behörigheten, porten och om kameran svarar.',
	'Checking…': 'Kontrollerar…',
	'Open Local Network settings': 'Öppna inställningar för Lokalt nätverk',
	'Camera settings': 'Kamerainställningar',
	Name: 'Namn',
	Protocol: 'Protokoll',
	'Sony VISCA over IP (UDP 52381)': 'Sony VISCA over IP (UDP 52381)',
	'VISCA over UDP, no header (PTZOptics 1259)': 'VISCA över UDP utan huvud (PTZOptics 1259)',
	'VISCA over TCP (PTZOptics 5678)': 'VISCA över TCP (PTZOptics 5678)',
	'Serial RS-232 / RS-422': 'Seriell RS-232 / RS-422',
	'Canon XC protocol (HTTP 80)': 'Canon XC-protokoll (HTTP 80)',
	'KXWell panel, serial RS-232': 'KXWell-panel, seriell RS-232',
	'KXWell panel over IP (TCP)': 'KXWell-panel över IP (TCP)',
	'IP address': 'IP-adress',
	Port: 'Port',
	'Serial port': 'Serieport',
	'Baud rate': 'Baudhastighet',
	Address: 'Adress',
	'User name': 'Användarnamn',
	Password: 'Lösenord',
	'Speed profile': 'Hastighetsprofil',
	Custom: 'Egen',
	'Max pan speed': 'Max panoreringsfart',
	'Max tilt speed': 'Max tiltfart',
	'Max zoom speed': 'Max zoomfart',
	'Max focus speed': 'Max fokusfart',
	'Send interval (ms)': 'Sändintervall (ms)',
	Save: 'Spara',
	Remove: 'Ta bort',
	'Picture address': 'Bildadress',
	'Worked out from the protocol': 'Räknas ut från protokollet',
	"A JPEG still from the camera, for preset images and the multiview. Left empty, Levande PTZ asks where the camera's protocol keeps one; without one it takes the capture card while it shows this camera.":
		'En JPEG-stillbild från kameran, till presetbilderna och multiview. Lämnas fältet tomt frågar Levande PTZ där kamerans protokoll brukar ha en; finns ingen tas bilden från capturekortet när det visar den här kameran.',
	'Blank if the camera needs none': 'Tomt om kameran inte kräver något',
	'Find cameras ': 'Hitta kameror',
	'Choose a port…': 'Välj en port…',
	'No ONVIF cameras answered': 'Inga ONVIF-kameror svarade',
	'Looking…': 'Letar…',
	Tally: 'Tally',
	'ATEM input': 'ATEM-ingång',
	'No camera': 'Ingen kamera',
	'Tally is sent to VISCA, Panasonic and Canon cameras only':
		'Tally skickas bara till VISCA-, Panasonic- och Canon-kameror',
	'Give the ATEM address under Settings to use tally': 'Ange ATEM-adressen under Inställningar för att använda tally',
	'On program now: tally lamp on': 'I program nu: tallylampan tänd',
	'Not on program: tally lamp off': 'Inte i program: tallylampan släckt',
	'Control panels': 'Kontrollpaneler',
	"Lets a Panasonic AW-RP60, Canon RC-IP100 or Sony RM-IP500 drive this camera through Levande PTZ. Give the camera one of this computer's IP addresses here, and enter that address as the camera's address in the controller. Each camera needs an address of its own: Add a new address gives this Mac a free one on the camera's network (macOS asks for an administrator's password), and it stays after a restart.":
		'Låter en Panasonic AW-RP60, Canon RC-IP100 eller Sony RM-IP500 styra kameran via Levande PTZ. Ge kameran en av datorns IP-adresser här, och skriv in samma adress som kamerans adress i panelen. Varje kamera behöver en egen adress: Lägg till en ny adress ger Macen en ledig adress på kamerans nät (macOS frågar efter administratörslösenord), och den ligger kvar efter omstart.',
	'Panel address': 'Paneladress',
	None: 'Ingen',
	'Add a new address': 'Lägg till en ny adress',
	'Remove from this Mac': 'Ta bort från den här Macen',
	'Finding a free address…': 'Letar efter en ledig adress…',
	'How to set up the controller': 'Så ställer du in panelen',
	'not on this computer': 'inte på den här datorn',
	'Not on any network this computer is connected to': 'Inte på något nät som datorn är ansluten till',
	'Pick a free camera button, e.g. CAM 1.': 'Välj en ledig kameraknapp, t.ex. CAM 1.',
	'Pick a free camera number.': 'Välj ett ledigt kameranummer.',
	'Pick a free camera button.': 'Välj en ledig kameraknapp.',
	'Select that camera on the panel.': 'Välj den kameran på panelen.',
	'Menu (or the panel’s web page): Camera › IP Setting (Camera Select › Camera IP on some).':
		'Menyn (eller panelens webbsida): Camera › IP Setting (Camera Select › Camera IP på vissa).',
	'Menu: Camera › Camera registration (Register camera).': 'Menyn: Camera › Camera registration (Register camera).',
	'Menu: Camera › Camera settings (Assign).': 'Menyn: Camera › Camera settings (Assign).',
	'Save, then press that camera button: the camera view here says "Controlled from …".':
		'Spara och tryck på kameraknappen: kameravyn här visar då "Styrs från …".',
	'The panel and this Mac must be on the same network. Each camera has its own address, so a panel with several cameras gets one address per camera button.':
		'Panelen och Macen måste vara på samma nät. Varje kamera har en egen adress, så en panel med flera kameror får en adress per kameraknapp.',

	// Status
	Idle: 'Vilande',
	'Not connected': 'Inte ansluten',
	Responding: 'Svarar',
	'Not responding': 'Svarar inte',
	'No replies yet': 'Inga svar än',
	Disconnected: 'Frånkopplad',
	Connected: 'Ansluten',
	'Connecting…': 'Ansluter…',
	Off: 'Av',
	'Starting…': 'Startar…',
	'Capture failed': 'Inspelningen misslyckades',

	// Controller view
	Drives: 'Styr',
	Pan: 'Panorering',
	Tilt: 'Tilt',
	'Stick assignments': 'Spakar',
	Layout: 'Layout',
	'Name for these assignments': 'Namn på de här inställningarna',
	'Save layout': 'Spara layout',
	Delete: 'Ta bort',
	Control: 'Reglage',
	Does: 'Gör',
	Invert: 'Invertera',
	Deadzone: 'Dödzon',
	Curve: 'Kurva',
	'Max speed': 'Maxfart',
	'Button assignments': 'Knappar',
	Button: 'Knapp',
	'Forget this controller': 'Glöm den här kontrollen',
	Nothing: 'Ingenting',
	Camera: 'Kamera',
	'Next camera': 'Nästa kamera',
	'Previous camera': 'Föregående kamera',
	'While held': 'Medan knappen hålls',
	'Zoom in': 'Zooma in',
	'Zoom out': 'Zooma ut',
	'Focus far': 'Fokus långt',
	'Focus near': 'Fokus nära',
	'One-push autofocus': 'One-push autofokus',
	'Autofocus on': 'Autofokus på',
	'Autofocus off (manual)': 'Autofokus av (manuell)',
	'Gain up': 'Gain upp',
	'Gain down': 'Gain ner',
	'Iris open': 'Öppna iris',
	'Iris close': 'Stäng iris',
	'Auto iris on': 'Autoiris på',
	'Auto iris off (manual)': 'Autoiris av (manuell)',
	'Scenes and lock': 'Scener och lås',
	'Lock / unlock this camera': 'Lås / lås upp kameran',
	'Left stick': 'Vänster spak',
	'Right stick': 'Höger spak',

	// Settings
	'Remote control API': 'API för fjärrstyrning',
	'A WebSocket API for Companion and other software: camera and controller status, live movement, and control. See':
		'Ett WebSocket-API för Companion och andra program: status för kameror och kontroller, rörelser i realtid och styrning. Se',
	'in the repository.': 'i repot.',
	Enabled: 'På',
	'Allow connections from other computers': 'Tillåt anslutningar från andra datorer',
	'Phone and iPad': 'Mobil och iPad',
	'Open the address in the browser on a phone or iPad on the same network to move cameras, recall presets and scenes. It needs the API on and "Allow connections from other computers".':
		'Öppna adressen i webbläsaren på en mobil eller iPad på samma nät för att styra kameror och kalla fram presets och scener. API:et måste vara på, med "Tillåt anslutningar från andra datorer".',
	'Tally from ATEM': 'Tally från ATEM',
	"Lights the tally lamp of the camera on program. Give each camera its ATEM input under the camera's Tally settings. VISCA, Panasonic and Canon cameras.":
		'Tänder tallylampan på kameran som är i program. Ge varje kamera dess ATEM-ingång under kamerans Tally. VISCA-, Panasonic- och Canon-kameror.',
	'ATEM address': 'ATEM-adress',
	'e.g. 192.168.10.240, empty for off': 't.ex. 192.168.10.240, tomt för av',
	'Capture card fed from': 'Capturekortet matas från',
	"Nothing: leave the ATEM's outputs alone": 'Ingenting: låt ATEM:ens utgångar vara',
	'Picture follows': 'Bilden följer',
	'The DJI controller': 'DJI-kontrollen',
	'That ATEM aux output is switched to the camera the DJI controller is on, so the picture on the controller follows the camera it moves. Or to the camera a hardware panel last moved, when it follows the panel.':
		'ATEM:ens aux-utgång växlas till kameran som DJI-kontrollen styr, så att bilden i kontrollen följer kameran den rör. Eller till kameran som en hårdvarupanel senast rörde, när bilden följer panelen.',
	'While live': 'I sändning',
	"What happens to the camera on program, by the ATEM's tally. Give each camera its ATEM input under the camera's Tally settings.":
		'Vad som gäller för kameran som är i program, enligt ATEM:ens tally. Ge varje kamera dess ATEM-ingång under kamerans Tally.',
	"Lock the live camera: it can't be moved or recalled while it is on program":
		'Lås kameran som är live: den kan inte röras eller få presets medan den är i program',
	'No presets or Home on the live camera (small moves still work)':
		'Inga presets eller Home på kameran som är live (små rörelser går fortfarande)',
	'Top speed while live': 'Toppfart i sändning',
	'No camera live': 'Ingen kamera är live',
	'Hardware controllers driving cameras through their panel addresses (set under each camera), and the camera each one last moved: most likely the one picked on it. Known once it moves a camera or recalls a preset.':
		'Hårdvarupaneler som styr kameror via sina paneladresser (ställs in under varje kamera), och kameran var och en senast rörde: troligen den som är vald på panelen. Syns när den har rört en kamera eller kallat fram en preset.',
	'No panel has moved a camera yet': 'Ingen panel har rört en kamera än',
	'Video to controller': 'Video till kontrollen',
	'The picture from a capture card, such as an Elgato Cam Link 4K, as an RTSP stream: open it on a controller with a screen (a DJI RC Pro, a tablet) in an RTSP player such as VLC. The controller has to be on a network that reaches this computer.':
		'Bilden från ett capturekort, t.ex. Elgato Cam Link 4K, som RTSP-ström: öppna den på en kontroll med skärm (DJI RC Pro, en surfplatta) i en RTSP-spelare som VLC. Kontrollen måste vara på ett nät som når datorn.',
	'Capture device': 'Capturekort',
	Size: 'Storlek',
	'Frame rate': 'Bildfrekvens',
	'Bitrate (Mbit/s)': 'Bithastighet (Mbit/s)',
	'RTSP port': 'RTSP-port',
	Network: 'Nätverk',
	'All networks': 'Alla nät',
	'First capture card': 'Första capturekortet',
	'The network the controller watches on, e.g. Wi-Fi while the cameras are on a cable.':
		'Nätet som kontrollen tittar på, t.ex. Wi-Fi medan kamerorna är på kabel.',
	'Open the first address in a browser on the controller (least delay), or the second in an RTSP player':
		'Öppna den första adressen i en webbläsare på kontrollen (minst fördröjning), eller den andra i en RTSP-spelare',
	Profiles: 'Profiler',
	'The whole setup for a place or a production, saved under a name: cameras, panel addresses, tally inputs, scenes, picture addresses, the live settings and which camera each controller drives. Loading one replaces those; the API, video and language stay.':
		'Hela uppsättningen för en plats eller produktion, sparad under ett namn: kameror, paneladresser, tallyingångar, scener, bildadresser, inställningarna för sändning och vilken kamera varje kontroll styr. När en profil laddas ersätts de; API, video och språk ligger kvar.',
	'Name, e.g. Rådman or Konserthuset': 'Namn, t.ex. Rådman eller Konserthuset',
	'Save current setup': 'Spara nuvarande uppsättning',
	'No profiles saved yet.': 'Inga profiler sparade än.',
	Load: 'Ladda',
	'Give the profile a name': 'Ge profilen ett namn',
	Language: 'Språk',
	'Support and backup': 'Support och säkerhetskopior',
	'Everything Levande PTZ does is written to a log. An error report packs the logs, the settings (without passwords) and the state of every camera into one file to send on. The settings are backed up every day; the last 14 days are kept.':
		'Allt Levande PTZ gör skrivs till en logg. En felrapport packar loggarna, inställningarna (utan lösenord) och läget för varje kamera i en fil att skicka vidare. Inställningarna säkerhetskopieras varje dag; de senaste 14 dagarna sparas.',
	'Save error report…': 'Spara felrapport…',
	'Open the logs folder': 'Öppna loggmappen',
	'Export settings…': 'Exportera inställningar…',
	'Import settings…': 'Importera inställningar…',
	Backup: 'Säkerhetskopia',
	Restore: 'Återställ',
	'Packing the report…': 'Packar rapporten…',
	' (before import)': ' (före import)',

	// Find cameras, network check
	'Search the networks': 'Sök på näten',
	"Looks for cameras on every network this Mac is on: Sony's own search (the BRC-H800's IP card and newer Sony cameras answer it) and ONVIF (most other makes). Add one with a click; the protocol is picked for it.":
		'Letar efter kameror på alla nät som Macen är ansluten till: Sonys egen sökning (BRC-H800:ans IP-kort och nyare Sony-kameror svarar) och ONVIF (de flesta andra märken). Lägg till en med ett klick; protokollet väljs åt dig.',
	'Searching…': 'Söker…',
	'Nothing found yet. Search, or add a camera by hand.': 'Inget hittat än. Sök, eller lägg till en kamera för hand.',
	Model: 'Modell',
	'No cameras answered. Check that this Mac is on the camera network, or add a camera by hand.':
		'Inga kameror svarade. Kontrollera att Macen är ansluten till kameranätet, eller lägg till en kamera för hand.',
	Add: 'Lägg till',
	'Network check': 'Nätverkskoll',
	'Check every camera': 'Kontrollera alla kameror',
	"This Mac's networks": 'Macens nät',
	'Reached over': 'Nås via',
	Check: 'Kontroll',
	'none of them': 'inget av dem',
	'No problems found.': 'Inga problem hittades.',

	// Scenes, multiview
	'New scene': 'Ny scen',
	'A scene sends several cameras to their presets at once, e.g. "Speaker" or "Panel". Recall one from the list on the left, a controller button or the API. Locked cameras and, when set, the live camera stay where they are.':
		'En scen skickar flera kameror till sina presets på en gång, t.ex. "Talare" eller "Panel". Kalla fram en från listan till vänster, en knapp på en kontroll eller API:et. Låsta kameror, och kameran som är live när det är valt, står kvar.',
	'No scenes yet.': 'Inga scener än.',
	Recall: 'Kalla fram',
	'– stays': '– står kvar',
	'no cameras': 'inga kameror',
	'A click picks the camera for': 'Ett klick väljer kamera för',
	'this window': 'det här fönstret',
	'Stills from the cameras, a few a second. A camera without a picture of its own shows the capture card while it is on it. Red frame: live. Click a camera to pick it.':
		'Stillbilder från kamerorna, några i sekunden. En kamera utan egen bild visar capturekortet när det är på den. Röd ram: live. Klicka på en kamera för att välja den.',
	'Fetching…': 'Hämtar…',
	'No picture': 'Ingen bild',

	// Empty view
	'Welcome to Levande PTZ': 'Välkommen till Levande PTZ',
	'Add a camera, then connect a controller: a gamepad, or a DJI drone remote over USB.':
		'Lägg till en kamera och anslut sedan en kontroll: en handkontroll eller en DJI-drönarkontroll via USB.',

	// From the main process
	'The camera answers. All is well.': 'Kameran svarar. Allt är bra.',
	'No fault found, but the camera has not answered yet.': 'Inget fel hittades, men kameran har inte svarat än.',
	'Serial port ': 'Serieport',
	'No serial port picked': 'Ingen serieport vald',
	'Pick the serial port the camera is connected to.': 'Välj serieporten som kameran är ansluten till.',
	'The camera has no IP address': 'Kameran har ingen IP-adress',
	"Enter the camera's IP address.": 'Skriv in kamerans IP-adress.',
	'Local Network permission': 'Behörighet för lokalt nätverk',
	'macOS is blocking Levande PTZ from the local network. Turn Levande PTZ on under System Settings › Privacy & Security › Local Network, then quit and reopen the app.':
		'macOS stänger ute Levande PTZ från det lokala nätverket. Slå på Levande PTZ under Systeminställningar › Integritet och säkerhet › Lokalt nätverk, och avsluta och öppna sedan appen igen.',
	Route: 'Väg',
	Sending: 'Sändning',
	'Port 52381': 'Port 52381',
	'Only Levande PTZ listens for the answers': 'Bara Levande PTZ lyssnar efter svaren',
	'Answers commands': 'Svarar på kommandon',
	'Has not answered': 'Har inte svarat',
	'Stopped answering': 'Har slutat svara',
	'The network is fine but the camera does not answer VISCA. Check that VISCA over IP is on in the camera, and the protocol and address here.':
		'Nätet fungerar men kameran svarar inte på VISCA. Kontrollera att VISCA over IP är påslaget i kameran, och protokollet och adressen här.',
	'The network is fine but the camera does not answer. Check the protocol, user name and password.':
		'Nätet fungerar men kameran svarar inte. Kontrollera protokoll, användarnamn och lösenord.',
	'The camera did not answer': 'Kameran svarade inte',
	'This camera has no picture of its own': 'Kameran har ingen egen bild',
	'The camera wants a user name and password for its picture': 'Kameran vill ha användarnamn och lösenord för sin bild',
	'The camera took too long to send a picture': 'Kameran tog för lång tid att skicka en bild',
	'The camera sent something other than a picture': 'Kameran skickade något annat än en bild',
	'No such camera': 'Kameran finns inte',
	'No such profile': 'Profilen finns inte',
	'No such backup': 'Säkerhetskopian finns inte',
	"The camera's address is on none of this Mac's networks": 'Kamerans adress är inte på något av Macens nät',
	'Iris works on VISCA and Panasonic cameras only': 'Iris fungerar bara på VISCA- och Panasonic-kameror',
	'Gain up/down works on VISCA cameras only': 'Gain upp/ner fungerar bara på VISCA-kameror',
	'This camera is not spoken to in VISCA': 'Kameran styrs inte med VISCA',
}

/** Texts with names, numbers and addresses in them */
const PATTERNS: [RegExp, (...m: string[]) => string][] = [
	[/^Driven by (.+)$/, (_, who) => `Styrs av ${who}`],
	[/^→ no camera$/, () => '→ ingen kamera'],
	[/^Reached over (.+)$/, (_, n) => `Nås via ${n}`],
	[/^Controlled from (.+?)(?:\. Picked on (.+))?$/, (_, a, b) => `Styrs från ${a}${b ? `. Vald på ${b}` : ''}`],
	[
		/^Waiting for a controller: enter (.+) as this camera's address in it$/,
		(_, a) => `Väntar på en panel: skriv in ${a} som kamerans adress i den`,
	],
	[/^(.+), added by Levande PTZ\)(.*)$/, (_, a, b) => `${a}, tillagd av Levande PTZ)${b.replace(' – now ', ' – nu ')}`],
	[/^(.+) – now (.+)$/, (_, a, b) => `${a} – nu ${b}`],
	[/^(.+) is locked$/, (_, n) => `${n} är låst`],
	[/^(.+) is live and locked$/, (_, n) => `${n} är live och låst`],
	[/^(.+) is live: no presets on it$/, (_, n) => `${n} är live: inga presets på den`],
	[/^Live now: (.+)$/, (_, n) => `Live nu: ${n}`],
	[/^(\d+)% \(no change\)$/, (_, p) => `${p} % (ingen ändring)`],
	[/^(\d+)%$/, (_, p) => `${p} %`],
	[/^Recall: (.+)$/, (_, d) => `Kalla fram: ${d}`],
	[/^Scene (\d+)$/, (_, n) => `Scen ${n}`],
	[/^Scene: (.+)$/, (_, n) => `Scen: ${n}`],
	[/^Preset (\d+)$/, (_, n) => `Preset ${n}`],
	[/^Recall preset (\d+)$/, (_, n) => `Kalla fram preset ${n}`],
	[/^Switch to (.+)$/, (_, n) => `Byt till ${n}`],
	[/^Panel (.+) \(not seen since start\)$/, (_, p) => `Panel ${p} (inte sedd sedan start)`],
	[/^Panel (.+)$/, (_, p) => `Panel ${p}`],
	[/^Input (\d+)$/, (_, n) => `Ingång ${n}`],
	[/^(\d+) found\.$/, (_, n) => `${n} hittade.`],
	[/^(\d+) found: choose one…$/, (_, n) => `${n} hittade: välj en…`],
	[/^Added as (.+)$/, (_, n) => `Tillagd som ${n}`],
	[/^(\d+) cameras · saved (.+)$/, (_, n, d) => `${n} kameror · sparad ${d}`],
	[/^Saved as (.+)$/, (_, n) => `Sparad som ${n}`],
	[/^(.+) loaded\.$/, (_, n) => `${n} är laddad.`],
	[/^Exported to (.+)$/, (_, f) => `Exporterad till ${f}`],
	[
		/^Imported from (.+)\. What was there before is kept as a backup\.$/,
		(_, f) => `Importerad från ${f}. Det som fanns innan sparas som säkerhetskopia.`,
	],
	[/^Restored (.+)\.$/, (_, n) => `Återställde ${n}.`],
	[/^The report could not be saved: (.+)$/, (_, e) => `Rapporten kunde inte sparas: ${e}`],
	[/^(\d+) (?:client|clients)$/, (_, n) => `${n} ${n === '1' ? 'klient' : 'klienter'}`],
	[
		/^Listening on (.+?)( \(this computer only\))?$/,
		(_, u, only) => `Lyssnar på ${u}${only ? ' (bara den här datorn)' : ''}`,
	],
	[/^just now$/, () => 'nyss'],
	[/^(\d+) min ago$/, (_, n) => `för ${n} min sedan`],
	[/^(\d+) h ago$/, (_, n) => `för ${n} h sedan`],
	[/^Not connected to the ATEM(.*)$/, (_, r) => `Inte ansluten till ATEM${r}`],
	// Diagnosis
	[/^(.+) is on (.+) \(this Mac is (.+)\)$/, (_, h, n, a) => `${h} är på ${n} (Macen har ${a})`],
	[
		/^(.+) is on none of this Mac's networks \((.*)\); it can only be reached through a router$/,
		(_, h, l) => `${h} är inte på något av Macens nät (${l}); den kan bara nås via en router`,
	],
	[
		/^macOS refused to send to (.+) \((.+)\) although the network is connected$/,
		(_, h, c) => `macOS vägrade skicka till ${h} (${c}) trots att nätet är anslutet`,
	],
	[/^No way to (.+) \((.+)\)$/, (_, h, c) => `Ingen väg till ${h} (${c})`],
	[
		/^This Mac has no way to (.+)\. Connect it to the camera network, or check the camera's address\.$/,
		(_, h) => `Macen har ingen väg till ${h}. Anslut den till kameranätet, eller kontrollera kamerans adress.`,
	],
	[/^Port (\d+) answers$/, (_, p) => `Port ${p} svarar`],
	[/^The camera is there but refuses port (\d+)$/, (_, p) => `Kameran finns men tar inte emot på port ${p}`],
	[/^Nothing answers on (.+) within 3 seconds$/, (_, h) => `Inget svar från ${h} inom 3 sekunder`],
	[
		/^The camera answers but not on port (\d+)\. Check the protocol and port, and that control over IP is on in the camera\.$/,
		(_, p) =>
			`Kameran svarar men inte på port ${p}. Kontrollera protokoll och port, och att styrning över IP är påslaget i kameran.`,
	],
	[
		/^(.+) does not answer\. Check that the camera is on, the cable, and its address\.$/,
		(_, h) => `${h} svarar inte. Kontrollera att kameran är på, kabeln och adressen.`,
	],
	[/^macOS lets the app send to (.+)$/, (_, h) => `macOS låter appen skicka till ${h}`],
	[
		/^Also held by (.+): Sony cameras answer to that port, so the answers may go there$/,
		(_, w) => `Hålls också av ${w}: Sony-kameror svarar till den porten, så svaren kan hamna där`,
	],
	[
		/^Another program holds port 52381 \((.+)\)\. Quit it, then reopen Levande PTZ\.$/,
		(_, w) => `Ett annat program håller port 52381 (${w}). Avsluta det och öppna sedan Levande PTZ igen.`,
	],
	[/^Stopped answering: (.+)$/, (_, e) => `Har slutat svara: ${e}`],
	[/^Has not answered: (.+)$/, (_, e) => `Har inte svarat: ${e}`],
	[/^The camera answered (\d+) for its picture$/, (_, c) => `Kameran svarade ${c} på frågan om bild`],
	// Network check
	[
		/^(.+) \((.+)\) is on none of this Mac's networks: check the cable or the camera's address\.$/,
		(_, n, h) => `${n} (${h}) är inte på något av Macens nät: kontrollera kabeln eller kamerans adress.`,
	],
	[/^(.+) has this Mac's own address \((.+)\)\.$/, (_, n, h) => `${n} har Macens egen adress (${h}).`],
	[
		/^(.+)'s panel address (.+) is not on this Mac now, so no panel can reach it\.$/,
		(_, n, a) => `${n}s paneladress ${a} finns inte på Macen nu, så ingen panel når den.`,
	],
	[
		/^(.+) is reached over Wi-Fi: a cable is steadier for control\.$/,
		(_, n) => `${n} nås via Wi-Fi: kabel är stabilare för styrning.`,
	],
	[/^(.+) have the same address, (.+)\.$/, (_, n, h) => `${n.replace(' and ', ' och ')} har samma adress, ${h}.`],
	[/^(.+) \(not on this Mac\)$/, (_, a) => `${a} (inte på den här Macen)`],
	[/^IP address: (.+), port 80, connection AW \/ IP\.$/, (_, a) => `IP-adress: ${a}, port 80, anslutning AW / IP.`],
	[
		/^Protocol XC, IP address (.+), port 80, no user name or password\.$/,
		(_, a) => `Protokoll XC, IP-adress ${a}, port 80, inget användarnamn eller lösenord.`,
	],
	[
		/^Protocol VISCA over IP, IP address (.+), port 52381\.$/,
		(_, a) => `Protokoll VISCA over IP, IP-adress ${a}, port 52381.`,
	],
]

export function translate(text: string): string {
	const trimmed = text.trim()
	if (!trimmed) return text
	// The page's own texts wrap over several lines in the HTML
	const key = trimmed.replace(/\s+/g, ' ')
	let out = EXACT[key]
	if (out === undefined) {
		for (const [pattern, replace] of PATTERNS) {
			const m = pattern.exec(key)
			if (m) {
				out = replace(...m)
				break
			}
		}
	}
	if (out === undefined || out === key) return text
	// Keep the spacing round the text as it was
	const lead = text.slice(0, text.indexOf(trimmed))
	const tail = text.slice(text.indexOf(trimmed) + trimmed.length)
	return lead + out + tail
}

const ATTRIBUTES = ['placeholder', 'title', 'aria-label']
const SKIP = new Set(['SCRIPT', 'STYLE', 'PRE', 'CODE', 'TEXTAREA'])

function translateNode(node: Node): void {
	if (node.nodeType === Node.TEXT_NODE) {
		const parent = node.parentElement
		if (!parent || SKIP.has(parent.tagName) || parent.closest('[data-no-translate]')) return
		const next = translate(node.nodeValue ?? '')
		if (next !== node.nodeValue) node.nodeValue = next
		return
	}
	if (node.nodeType !== Node.ELEMENT_NODE) return
	const element = node as Element
	if (SKIP.has(element.tagName) || element.hasAttribute('data-no-translate')) return
	for (const name of ATTRIBUTES) {
		const value = element.getAttribute(name)
		if (value) {
			const next = translate(value)
			if (next !== value) element.setAttribute(name, next)
		}
	}
	for (const child of element.childNodes) translateNode(child)
}

let observer: MutationObserver | undefined

/** Translate the page now and everything drawn into it from now on */
export function startTranslating(language: string): void {
	if (language !== 'sv' || observer) return
	document.documentElement.lang = 'sv'
	// Words the style sheet puts in
	document.documentElement.style.setProperty('--locked-label', "'låst · '")
	document.documentElement.style.setProperty('--locked-label-after', "' · låst'")
	translateNode(document.body)
	observer = new MutationObserver((mutations) => {
		for (const m of mutations) {
			if (m.type === 'characterData') translateNode(m.target)
			else if (m.type === 'attributes') translateNode(m.target)
			else for (const node of m.addedNodes) translateNode(node)
		}
	})
	observer.observe(document.body, {
		subtree: true,
		childList: true,
		characterData: true,
		attributes: true,
		attributeFilter: ATTRIBUTES,
	})
	// Dialogs the window opens itself
	const confirmOriginal = window.confirm.bind(window)
	window.confirm = (message?: string) => confirmOriginal(message === undefined ? message : translateSentence(message))
}

/** Confirm questions, with names in them */
function translateSentence(text: string): string {
	const rules: [RegExp, (...m: string[]) => string][] = [
		[/^Remove (.+)\?$/, (_, n) => `Ta bort ${n}?`],
		[/^Delete the scene (.+)\?$/, (_, n) => `Ta bort scenen ${n}?`],
		[/^Delete the profile (.+)\?$/, (_, n) => `Ta bort profilen ${n}?`],
		[/^Delete the saved layout "(.+)"\?$/, (_, n) => `Ta bort den sparade layouten "${n}"?`],
		[/^Forget (.+) and its assignments\?$/, (_, n) => `Glöm ${n} och dess inställningar?`],
		[
			/^Load (.+)\? The cameras and their settings are replaced by the profile's\.$/,
			(_, n) => `Ladda ${n}? Kamerorna och deras inställningar ersätts av profilens.`,
		],
		[/^Replace the settings with the backup (.+)\?$/, (_, n) => `Ersätt inställningarna med säkerhetskopian ${n}?`],
		[
			/^Take (.+) away from this Mac\? The panel can then no longer reach (.+) there\.$/,
			(_, a, n) => `Ta bort ${a} från Macen? Panelen kan då inte längre nå ${n} där.`,
		],
	]
	for (const [pattern, replace] of rules) {
		const m = pattern.exec(text)
		if (m) return replace(...m)
	}
	return translate(text)
}
