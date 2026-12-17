import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Component } from '@angular/core';
import { CloudAppRestService, CloudAppConfigService, CloudAppEventsService } from '@exlibris/exl-cloudapp-angular-lib';
import { firstValueFrom, Observable, Subject, takeUntil } from 'rxjs';

interface AnalyticsSeed {
  mmsId: string;
  inventoryNumber: string;
}

type SourceMode = 'sru' | 'analytics';

interface BibRecord {
  mmsId: string;
  title: string;
  author: string;
  extent: string;
  isbn: string;
  issn: string;
  isSerial: boolean;
}

interface FilterOption { code: string; label: string; }
interface RangeRun { cancel$: Subject<void>; }

interface InventoryItem {
  libraryCode: string;
  libraryName: string;
  locationCode: string;
  inventoryNumber: string;
  callNumber: string;
  location: string;
  mmsId: string;

  title: string;
  author: string;
  extent: string;
  isbn: string;
  issn: string;
  isSerial: boolean;

  description: string;
  materialType: string;

  inventoryDate: string;
  inventoryPrice: string;
  internalNote2: string;

  poLine: string;
  acquisitionMethod: string;
  vendor: string;
  invoiceNumber: string;

  barcode: string;
}

@Component({
  selector: 'app-main',
  templateUrl: './main.component.html',
  styleUrls: ['./main.component.scss']
})
export class MainComponent {

  inventoryFrom = '';
  inventoryTo = '';

  loading = false;
  creatingPdf = false;

  errorMessage = '';
  resultMessage = '';
  progressMessage = '';

  warnings: string[] = [];
  items: InventoryItem[] = [];
  allItems: InventoryItem[] = [];
  libraries: FilterOption[] = [];
  locations: FilterOption[] = [];
  selectedLibrary = '';
  selectedLocation = '';
  filtersLoading = false;
  filterWarning = '';
  loadedFrom = '';
  loadedTo = '';
  rangeLoaded = false;
  private locationRequest = 0;
  private activeRun: RangeRun | null = null;

  locationOptionLabel(option: FilterOption): string {
    return option.label === option.code || option.label.endsWith('(' + option.code + ')')
      ? option.label : option.label + ' (' + option.code + ')';
  }

  private assertActive(run: RangeRun): void {
    if (this.activeRun !== run) throw new Error('Načítání bylo zrušeno.');
  }

  private async rangeValue<T>(run: RangeRun, source: Observable<T>): Promise<T> {
    this.assertActive(run);
    const value = await firstValueFrom(source.pipe(takeUntil(run.cancel$)));
    this.assertActive(run);
    return value;
  }

  cancelLoad(): void {
    const run = this.activeRun;
    if (!run) return;
    // Invalidate before notifying subscribers, so late results cannot change the UI.
    this.activeRun = null;
    run.cancel$.next();
    run.cancel$.complete();
    this.loading = false;
    this.items = [];
    this.allItems = [];
    this.rangeLoaded = false;
    this.progressMessage = '';
    this.errorMessage = '';
    this.warnings = [];
    this.resultMessage = 'Načítání bylo zrušeno. Stiskněte Načíst pro nový pokus.';
  }

  private code(value: any): string {
    return String(value?.value ?? value?.code ?? value ?? '').trim();
  }

  private options(rows: any[]): FilterOption[] {
    return rows.map(row => ({ code: this.code(row.code), label: String(row.name || row.description || row.desc || this.code(row.code)) }))
      .filter(row => !!row.code).sort((a, b) => a.label.localeCompare(b.label, 'cs'));
  }

  private mergeOptions(first: FilterOption[], second: FilterOption[]): FilterOption[] {
    const map = new Map<string, FilterOption>();
    [...second, ...first].forEach(option => { if (option.code) map.set(option.code, option); });
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, 'cs'));
  }

  async loadLibraries(): Promise<void> {
    this.filtersLoading = true;
    try {
      const response = await firstValueFrom(this.restService.call<any>('/almaws/v1/conf/libraries?format=json'));
      this.libraries = this.options(response?.library || []);
    } catch (e) {
      this.filterWarning = 'Číselník knihoven není dostupný. Po načtení rozsahu lze filtrovat podle nalezených jednotek.';
    } finally { this.filtersLoading = false; }
  }

  async changeLibrary(code: string): Promise<void> {
    this.selectedLibrary = code;
    this.selectedLocation = '';
    this.locations = [];
    this.applyFilters();
    const request = ++this.locationRequest;
    this.filtersLoading = !!code;
    if (!code) return;
    try {
      const response = await firstValueFrom(this.restService.call<any>(`/almaws/v1/conf/libraries/${encodeURIComponent(code)}/locations?format=json`));
      if (request === this.locationRequest) this.locations = this.options(response?.location || []);
    } catch (e) {
      if (request === this.locationRequest) this.filterWarning = 'Číselník sbírek není dostupný. Použijte sbírky z načtených jednotek.';
    } finally {
      if (request === this.locationRequest) { this.filtersLoading = false; this.mergeResultOptions(); }
    }
  }

  private mergeResultOptions(): void {
    this.libraries = this.mergeOptions(this.libraries, this.allItems.map(item => ({code: item.libraryCode, label: item.libraryName || item.libraryCode})));
    if (this.selectedLibrary) this.locations = this.mergeOptions(this.locations, this.allItems.filter(item => item.libraryCode === this.selectedLibrary).map(item => ({code: item.locationCode, label: item.location || item.locationCode})));
  }

  applyFilters(): void {
    if (!this.rangeLoaded) return;
    this.items = this.allItems.filter(item => (!this.selectedLibrary || item.libraryCode === this.selectedLibrary) && (!this.selectedLocation || item.locationCode === this.selectedLocation));
    this.resultMessage = `Zobrazeno jednotek: ${this.items.length} z ${this.allItems.length}.`;
    if (!this.items.length) this.resultMessage += ' Výběru neodpovídají žádné jednotky.';
  }

  get filterLabel(): string {
    const lib = this.libraries.find(x => x.code === this.selectedLibrary)?.label || this.selectedLibrary;
    const loc = this.locations.find(x => x.code === this.selectedLocation)?.label || this.selectedLocation;
    return [lib, loc].filter(Boolean).join(' – ');
  }


  pdfUrl = '';
  pdfFilename = '';

  // Výchozí PDF zůstává na šířku; uživatel může před vytvořením PDF
  // přepnout na kompaktní variantu A4 na výšku.
  printOrientation: 'landscape' | 'portrait' = 'landscape';

  // Institucionální konfigurace. SRU je výchozí zdroj vyhledání.
  // Analytics zůstává jako volitelná alternativní cesta.
  sourceMode: SourceMode = 'sru';
  sruUrl = '';
  sruUsername = '';
  sruPassword = '';
  analyticsReportPath = '';
  institutionName = '';
  configurationLoaded = false;
  configurationSaving = false;
  configurationMessage = '';
  configurationError = '';

  private almaUrl = '';
  private instCode = '';
  private sruBaseUrl = '';
  private sruInventoryIndex = '';
  private readonly sruPatternBatchSize = 20;

  constructor(
    private restService: CloudAppRestService,
    private configService: CloudAppConfigService,
    private eventsService: CloudAppEventsService,
    private http: HttpClient
  ) {
  }

  async ngOnInit(): Promise<void> {
    try {
      const init: any = await firstValueFrom(this.eventsService.getInitData());
      this.instCode = String(init?.instCode || '').trim();
      this.almaUrl = String(init?.urls?.alma || '').trim();

      const config: any = await firstValueFrom(this.configService.get());
      this.sourceMode = config?.sourceMode === 'analytics' ? 'analytics' : 'sru';
      this.sruUrl = String(config?.sruUrl || '').trim();
      this.sruUsername = String(config?.sruUsername || '').trim();
      this.sruPassword = String(config?.sruPassword || '');
      this.analyticsReportPath = String(config?.analyticsReportPath || '').trim();
      this.institutionName = String(config?.institutionName || '').trim();
      this.sruBaseUrl = this.resolveSruBaseUrl(this.sruUrl);
      this.configurationLoaded = true;
      if (!this.configMode) void this.loadLibraries();
    } catch (error: any) {
      console.error('Configuration load error:', error);
      this.configurationLoaded = true;
      this.configurationError = 'Nepodařilo se načíst konfiguraci aplikace.';
    }
  }

  get configMode(): boolean {
    return window.location.hash.toLowerCase().includes('/config');
  }

  get isConfigured(): boolean {
    if (this.sourceMode === 'analytics') {
      return !!this.analyticsReportPath.trim();
    }
    return !!this.instCode && !!this.almaUrl;
  }

  async saveConfiguration(): Promise<void> {
    this.configurationMessage = '';
    this.configurationError = '';

    const sourceMode: SourceMode = this.sourceMode === 'analytics' ? 'analytics' : 'sru';
    const sruUrl = this.sruUrl.trim();
    const sruUsername = this.sruUsername.trim();
    const sruPassword = this.sruPassword;
    const analyticsReportPath = this.analyticsReportPath.trim();
    const institutionName = this.institutionName.trim();

    if (sourceMode === 'analytics') {
      if (!analyticsReportPath) {
        this.configurationError = 'Vyplňte cestu k Analytics reportu.';
        return;
      }
      if (!analyticsReportPath.startsWith('/shared/')) {
        this.configurationError = 'Cesta k Analytics reportu musí začínat /shared/.';
        return;
      }
    }

    if (sourceMode === 'sru' && ((sruUsername && !sruPassword) || (!sruUsername && sruPassword))) {
      this.configurationError = 'Pro autentizované SRU vyplňte uživatelské jméno i heslo.';
      return;
    }

    this.configurationSaving = true;
    try {
      await firstValueFrom(this.configService.set({
        sourceMode,
        sruUrl,
        sruUsername,
        sruPassword,
        analyticsReportPath,
        institutionName
      }));
      this.sourceMode = sourceMode;
      this.sruUrl = sruUrl;
      this.sruUsername = sruUsername;
      this.sruPassword = sruPassword;
      this.analyticsReportPath = analyticsReportPath;
      this.institutionName = institutionName;
      this.sruBaseUrl = this.resolveSruBaseUrl(sruUrl);
      this.sruInventoryIndex = '';
      this.configurationMessage = 'Nastavení bylo uloženo pro celou instituci.';
    } catch (e: any) {
      console.error('Configuration save error:', e);
      this.configurationError = e?.message || 'Nastavení se nepodařilo uložit.';
    } finally {
      this.configurationSaving = false;
    }
  }

  goToMain(): void {
    window.location.hash = '';
    if (!this.libraries.length && !this.filtersLoading) void this.loadLibraries();
  }

  async loadRange(): Promise<void> {
    if (this.loading || this.creatingPdf || this.filtersLoading) return;
    this.errorMessage = '';
    this.resultMessage = '';
    this.progressMessage = '';
    this.warnings = [];
    this.items = [];
    this.allItems = [];
    this.rangeLoaded = false;

    const from = this.inventoryFrom.trim();
    const to = this.inventoryTo.trim();

    if (!this.configurationLoaded) {
      this.errorMessage = 'Konfigurace aplikace se ještě načítá. Zkuste to za okamžik znovu.';
      return;
    }

    if (!this.isConfigured) {
      this.errorMessage = this.sourceMode === 'analytics'
        ? 'Pro zdroj Analytics nastavte v konfiguraci cestu k reportu.'
        : 'SRU nelze inicializovat. Zkontrolujte konfiguraci aplikace a SRU integration profile.';
      return;
    }

    const validation = this.validateRange(from, to);

    if (!validation.ok) {
      this.errorMessage = validation.message;
      return;
    }

    const run: RangeRun = { cancel$: new Subject<void>() };
    this.activeRun = run;
    this.loading = true;

    try {
      this.progressMessage = this.sourceMode === 'sru'
        ? 'Vyhledávám rozsah přes Alma SRU…'
        : 'Vyhledávám rozsah v Alma Analytics…';

      const seeds = this.sourceMode === 'sru'
        ? await this.loadSruSeeds(from, to, run)
        : await this.loadAnalyticsSeeds(from, to, run);
      this.assertActive(run);

      if (seeds.length === 0) {
        this.progressMessage = '';
        this.resultMessage = 'V zadaném rozsahu nebyly nalezeny žádné jednotky.';
        return;
      }

      const bibCache = new Map<string, BibRecord>();
      const itemResponseCache = new Map<string, any>();

      for (let i = 0; i < seeds.length; i++) {
        const seed = seeds[i];

        this.progressMessage =
          `Načítám bibliografické a jednotkové údaje ${i + 1} / ${seeds.length}…`;

        let bib = bibCache.get(seed.mmsId);
        if (!bib) {
          try {
            bib = await this.loadBibRecord(seed.mmsId, run);
            this.assertActive(run);
          } catch (e: any) {
            this.assertActive(run);
            const message = e?.message || String(e);
            this.warnings.push(
              `${seed.inventoryNumber}: nepodařilo se načíst MARC záznam – ${message}`
            );
            bib = {
              mmsId: seed.mmsId,
              title: '',
              author: '',
              extent: '',
              isbn: '',
              issn: '',
              isSerial: false
            };
          }
          bibCache.set(seed.mmsId, bib);
        }

        let itemResponse = itemResponseCache.get(seed.mmsId);
        if (!itemResponse) {
          itemResponse = await this.loadRawItemsForMms(seed.mmsId, run);
          this.assertActive(run);
          itemResponseCache.set(seed.mmsId, itemResponse);
        }

        this.addMatchingItem(seed, bib, itemResponse);
      }

      this.items.sort(
        (a, b) =>
          a.inventoryNumber.localeCompare(
            b.inventoryNumber,
            undefined,
            { numeric: true }
          )
      );

      const poLineCache =
        new Map<string, {
          acquisitionMethod: string;
          vendor: string;
          invoiceNumber: string;
        }>();

      for (let i = 0; i < this.items.length; i++) {
        const item = this.items[i];

        this.progressMessage =
          `Načítám akviziční údaje ${i + 1} / ${this.items.length}…`;

        if (this.isRetroItem(item.inventoryPrice, item.internalNote2)) {
          item.acquisitionMethod = 'Retrokatalogizace';
          item.inventoryPrice = '';
          continue;
        }

        if (!item.poLine) {
          continue;
        }

        if (poLineCache.has(item.poLine)) {
          const cached = poLineCache.get(item.poLine)!;
          item.acquisitionMethod = cached.acquisitionMethod;
          item.vendor = cached.vendor;
          item.invoiceNumber = cached.invoiceNumber;
          continue;
        }

        try {
          const acquisition = await this.loadAcquisitionData(item.poLine, run);
          this.assertActive(run);
          poLineCache.set(item.poLine, acquisition);
          item.acquisitionMethod = acquisition.acquisitionMethod;
          item.vendor = acquisition.vendor;
          item.invoiceNumber = acquisition.invoiceNumber;
        } catch (e: any) {
          this.assertActive(run);
          const message = e?.message || String(e);
          this.warnings.push(
            `${item.inventoryNumber}: PO line ${item.poLine} – ${message}`
          );
        }
      }

      this.progressMessage = '';

      const missing = seeds.length - this.items.length;
      this.resultMessage = `Načteno jednotek: ${this.items.length}.`;

      if (missing > 0) {
        this.warnings.push(
          `${this.sourceMode === 'sru' ? 'SRU' : 'Analytics'} vrátilo ${seeds.length} vazeb, ale přes REST bylo nalezeno ${this.items.length} odpovídajících jednotek.`
        );
      }
      this.allItems = this.items.slice();
      this.loadedFrom = from;
      this.loadedTo = to;
      this.rangeLoaded = true;
      this.mergeResultOptions();
      this.applyFilters();

    } catch (e: any) {
      if (this.activeRun !== run) return;
      this.items = [];
      this.allItems = [];
      this.rangeLoaded = false;
      this.progressMessage = '';
      this.errorMessage = e?.message || String(e);
      console.error(e);
    } finally {
      if (this.activeRun === run) {
        this.activeRun = null;
        run.cancel$.complete();
        this.loading = false;
      }
    }
  }

  private async loadSruSeeds(from: string, to: string, run: RangeRun): Promise<AnalyticsSeed[]> {
    this.sruBaseUrl = this.resolveSruBaseUrl(this.sruUrl);
    if (!this.sruInventoryIndex) {
      this.progressMessage = 'Zjišťuji SRU index pro přírůstkové číslo…';
      const index = await this.detectSruInventoryIndex(run);
      this.assertActive(run);
      this.sruInventoryIndex = index;
    }

    const wantedNumbers = this.generateInventoryNumbers(from, to);
    const wantedSet = new Set(wantedNumbers);
    const wildcardPatterns = wantedNumbers.map(value => `${value}*`);
    const mmsIds = new Set<string>();
    const batches = this.chunk(
      wildcardPatterns,
      this.sruPatternBatchSize
    );

    console.debug('SRU inventory wildcard patterns:', wildcardPatterns);

    for (let i = 0; i < batches.length; i++) {
      this.progressMessage =
        `Vyhledávám přes SRU ${i + 1} / ${batches.length}…`;
      const batchIds = await this.searchSruInventoryBatch(batches[i], run);
      this.assertActive(run);
      batchIds.forEach(id => mmsIds.add(id));
    }

    const seeds = new Map<string, AnalyticsSeed>();
    const ids = Array.from(mmsIds);
    for (let i = 0; i < ids.length; i++) {
      this.progressMessage = `Ověřuji přírůstková čísla přes REST ${i + 1} / ${ids.length}…`;
      const mmsId = ids[i];
      const response = await this.loadRawItemsForMms(mmsId, run);
      this.assertActive(run);
      const itemList = Array.isArray(response?.item) ? response.item : response?.item ? [response.item] : [];
      for (const item of itemList) {
        const inventoryNumber = String(item?.item_data?.inventory_number || '').trim();
        if (!inventoryNumber || !wantedSet.has(inventoryNumber)) continue;
        seeds.set(`${mmsId}|${inventoryNumber}`, { mmsId, inventoryNumber });
      }
    }
    return Array.from(seeds.values());
  }

  private async detectSruInventoryIndex(run: RangeRun): Promise<string> {
    const url = this.buildSruUrl({ version: '1.2', operation: 'explain' });
    let xmlText: string;
    try {
      xmlText = await this.getSruText(url, run);
      this.assertActive(run);
    } catch {
      throw new Error('Nelze použít Alma SRU. Zkontrolujte SRU integration profile a přístupové údaje.');
    }

    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('SRU Explain nevrátil platné XML.');

    const candidates: Array<{ name: string; title: string }> = [];
    for (const indexEl of Array.from(doc.getElementsByTagNameNS('*', 'index'))) {
      const title = Array.from(indexEl.getElementsByTagNameNS('*', 'title')).map(x => (x.textContent || '').trim()).filter(Boolean).join(' ');
      for (const nameEl of Array.from(indexEl.getElementsByTagNameNS('*', 'name'))) {
        const rawName = (nameEl.textContent || '').trim();
        if (!rawName) continue;
        const set = (nameEl.getAttribute('set') || '').trim();
        const name = set && !rawName.includes('.') ? `${set}.${rawName}` : rawName;
        candidates.push({ name, title });
      }
    }

    const ranked = candidates.map(c => {
      const blob = `${c.name} ${c.title}`.toLowerCase().replace(/[^a-z0-9]/g, '');
      let score = 0;
      if (blob.includes('inventorynumber')) score += 100;
      if (blob.includes('inventory')) score += 40;
      if (blob.includes('number')) score += 25;
      if (blob.includes('accession')) score += 20;
      if (blob.includes('item')) score += 10;
      return { ...c, score };
    }).filter(c => c.score >= 60).sort((a, b) => b.score - a.score);

    if (ranked.length) return ranked[0].name;

    const fallbacks = ['alma.inventoryNumber','alma.inventory_number','alma.itemInventoryNumber','alma.item_inventory_number'];
    for (const fallback of fallbacks) {
      const found = candidates.find(c => c.name.toLowerCase() === fallback.toLowerCase());
      if (found) return found.name;
    }

    console.warn('SRU indexes returned by Explain:', candidates);
    throw new Error('V SRU Explain nebyl nalezen index pro Inventory Number.');
  }

  private async searchSruInventoryBatch(patterns: string[], run: RangeRun): Promise<string[]> {
    // Alma's Inventory Number index supports wildcard searches with the
    // standard CQL '=' relation. Exact relation '==' is not supported
    // by this index in some Alma institutions (diagnostic 200840).
    const terms = patterns.map(
      value =>
        `${this.sruInventoryIndex} = "${this.escapeCql(value)}"`
    );
    const query = terms.length === 1 ? terms[0] : `(${terms.join(' or ')})`;
    const result = new Set<string>();
    let startRecord = 1;
    let total = 0;
    let first = true;

    while (first || startRecord <= total) {
      first = false;
      const url = this.buildSruUrl({
        version: '1.2', operation: 'searchRetrieve', recordSchema: 'marcxml', query,
        startRecord: String(startRecord), maximumRecords: '100'
      });
      const xmlText = await this.getSruText(url, run);
      this.assertActive(run);
      const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) throw new Error('SRU searchRetrieve nevrátil platné XML.');
      const diagnostics = Array.from(doc.getElementsByTagNameNS('*', 'diagnostic'));
      if (diagnostics.length) {
        const message = diagnostics.map(x => (x.textContent || '').trim()).filter(Boolean).join(' ');
        throw new Error(message || 'SRU odmítlo dotaz na přírůstková čísla.');
      }
      if (startRecord === 1) {
        const numberEl = doc.getElementsByTagNameNS('*', 'numberOfRecords')[0];
        total = Number(numberEl?.textContent || '0') || 0;
      }
      for (const field of Array.from(doc.getElementsByTagNameNS('*', 'controlfield'))) {
        if ((field.getAttribute('tag') || '') !== '001') continue;
        const mmsId = (field.textContent || '').trim();
        if (mmsId) result.add(mmsId);
      }
      startRecord += 100;
      if (!total || startRecord > total) break;
    }
    return Array.from(result);
  }

  private generateInventoryNumbers(from: string, to: string): string[] {
    const fromMatch = from.match(/^(.*?)(\d+)$/);
    const toMatch = to.match(/^(.*?)(\d+)$/);
    if (!fromMatch || !toMatch) return [];
    const prefix = fromMatch[1];
    const width = fromMatch[2].length;
    const fromNumber = Number(fromMatch[2]);
    const toNumber = Number(toMatch[2]);
    const result: string[] = [];
    for (let value = fromNumber; value <= toNumber; value++) result.push(prefix + String(value).padStart(width, '0'));
    return result;
  }

  private async getSruText(url: string, run: RangeRun): Promise<string> {
    if ((this.sruUsername && !this.sruPassword) || (!this.sruUsername && this.sruPassword)) {
      throw new Error('Pro autentizované SRU musí být vyplněno uživatelské jméno i heslo.');
    }
    try {
      if (this.sruUsername && this.sruPassword) {
        const target = new URL(url);
        const proxyUrl = `https://api.exldevnetwork.net/proxy${target.pathname}${target.search}`;
        const cloudAppToken = await this.rangeValue(run, this.eventsService.getAuthToken());
        return await this.rangeValue(run, this.http.get(proxyUrl, {
          responseType: 'text' as const,
          headers: new HttpHeaders({
            'X-Proxy-Host': target.host,
            'Authorization': `Bearer ${cloudAppToken}`,
            'X-Proxy-Auth': this.basicAuthorization(this.sruUsername, this.sruPassword),
            'Accept': 'application/xml,text/xml,*/*'
          })
        }));
      }
      return await this.rangeValue(run, this.http.get(url, { responseType: 'text' as const }));
    } catch (e: any) {
      if (e?.status === 401 || e?.status === 403 || e?.status === 407) {
        throw new Error('SRU odmítlo přihlášení. Zkontrolujte uživatelské jméno a heslo.');
      }
      throw e;
    }
  }

  private basicAuthorization(username: string, password: string): string {
    const bytes = new TextEncoder().encode(`${username}:${password}`);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return `Basic ${btoa(binary)}`;
  }

  private resolveSruBaseUrl(configuredUrl: string): string {
    const value = String(configuredUrl || '').trim();
    if (value) {
      if (value.startsWith('/')) {
        if (!this.almaUrl) throw new Error('Nelze vyhodnotit relativní SRU URL bez Alma URL.');
        return new URL(value, this.almaUrl).toString();
      }
      return value;
    }
    if (!this.almaUrl || !this.instCode) return '';
    return new URL(`/view/sru/${encodeURIComponent(this.instCode)}`, this.almaUrl).toString();
  }

  private buildSruUrl(params: Record<string, string>): string {
    if (!this.sruBaseUrl) throw new Error('SRU URL není nastavena.');
    const url = new URL(this.sruBaseUrl);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
  }

  private escapeCql(value: string): string {
    return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
    return result;
  }

  private async loadAnalyticsSeeds(
    from: string,
    to: string,
    run: RangeRun
  ): Promise<AnalyticsSeed[]> {

    const filter =
      `<sawx:expr xsi:type="sawx:comparison" op="between" ` +
      `xmlns:saw="com.siebel.analytics.web/report/v1.1" ` +
      `xmlns:sawx="com.siebel.analytics.web/expression/v1.1" ` +
      `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
      `xmlns:xsd="http://www.w3.org/2001/XMLSchema">` +
      `<sawx:expr xsi:type="sawx:sqlExpression">` +
      `"Physical Item Details"."Inventory Number"` +
      `</sawx:expr>` +
      `<sawx:expr xsi:type="xsd:string">${this.escapeXml(from)}</sawx:expr>` +
      `<sawx:expr xsi:type="xsd:string">${this.escapeXml(to)}</sawx:expr>` +
      `</sawx:expr>`;

    const url =
      '/almaws/v1/analytics/reports' +
      `?path=${encodeURIComponent(this.analyticsReportPath)}` +
      `&filter=${encodeURIComponent(filter)}` +
      '&limit=1000' +
      '&col_names=true';

    const response: any = await this.rangeValue(run, 
      this.restService.call<any>({
        url,
        headers: {
          accept: 'application/xml'
        }
      } as any)
    );

    console.log('Analytics raw response:', response);

    const seeds = this.parseAnalyticsResponse(response);
    console.log('Analytics seeds:', seeds);

    // Pojistka proti duplicitním řádkům Analytics.
    const unique = new Map<string, AnalyticsSeed>();
    for (const seed of seeds) {
      if (!seed.mmsId || !seed.inventoryNumber) {
        continue;
      }
      unique.set(`${seed.mmsId}|${seed.inventoryNumber}`, seed);
    }

    return Array.from(unique.values());
  }

  private parseAnalyticsResponse(response: any): AnalyticsSeed[] {
    // 1) XML Document / Element / XML string.
    const xmlDocument = this.toXmlDocument(response);
    if (xmlDocument) {
      const rowNodes = Array.from(
        xmlDocument.getElementsByTagNameNS('*', 'Row')
      );

      const parsed = rowNodes
        .map(row => ({
          mmsId: this.getXmlChildText(row, 'Column1'),
          inventoryNumber: this.getXmlChildText(row, 'Column2')
        }))
        .filter(row => !!row.mmsId && !!row.inventoryNumber);

      if (parsed.length > 0) {
        return parsed;
      }
    }

    // 2) CloudAppRestService může XML převést na JS objekt.
    // Struktura se může mezi verzemi knihovny lišit, proto Row hledáme
    // rekurzivně a nespoléháme pouze na jednu pevnou cestu.
    const rows = this.findAnalyticsRows(response);

    return rows
      .map((row: any) => ({
        mmsId: this.objectValue(this.getObjectProperty(row, 'Column1')),
        inventoryNumber: this.objectValue(this.getObjectProperty(row, 'Column2'))
      }))
      .filter((row: AnalyticsSeed) => !!row.mmsId && !!row.inventoryNumber);
  }

  private findAnalyticsRows(value: any): any[] {
    const found: any[] = [];
    const seen = new Set<any>();

    const visit = (node: any): void => {
      if (node === null || node === undefined) {
        return;
      }

      if (typeof node !== 'object') {
        return;
      }

      if (seen.has(node)) {
        return;
      }
      seen.add(node);

      if (Array.isArray(node)) {
        for (const item of node) {
          visit(item);
        }
        return;
      }

      for (const key of Object.keys(node)) {
        const child = node[key];
        const localKey = key.includes(':') ? key.split(':').pop()! : key;

        if (localKey.toLowerCase() === 'row') {
          if (Array.isArray(child)) {
            found.push(...child);
          } else if (child) {
            found.push(child);
          }
          continue;
        }

        visit(child);
      }
    };

    visit(value);
    return found;
  }

  private getObjectProperty(value: any, wantedName: string): any {
    if (!value || typeof value !== 'object') {
      return undefined;
    }

    if (Object.prototype.hasOwnProperty.call(value, wantedName)) {
      return value[wantedName];
    }

    const wanted = wantedName.toLowerCase();
    for (const key of Object.keys(value)) {
      const localKey = key.includes(':') ? key.split(':').pop()! : key;
      if (localKey.toLowerCase() === wanted) {
        return value[key];
      }
    }

    return undefined;
  }

  private objectValue(value: any): string {
    if (value === null || value === undefined) {
      return '';
    }
    if (typeof value === 'string' || typeof value === 'number') {
      return String(value).trim();
    }
    if (typeof value === 'object') {
      if (typeof value.textContent === 'string') {
        return value.textContent.trim();
      }
      return String(
        value['#text'] ??
        value['_'] ??
        value['text'] ??
        value['_text'] ??
        value['__text'] ??
        value['$text'] ??
        ''
      ).trim();
    }
    return String(value).trim();
  }

  private async loadBibRecord(mmsId: string, run: RangeRun): Promise<BibRecord> {
    const url =
      `/almaws/v1/bibs/${encodeURIComponent(mmsId)}` +
      '?view=full&format=xml';

    const response: any = await this.rangeValue(run, 
      this.restService.call<any>({
        url,
        headers: {
          accept: 'application/xml'
        }
      } as any)
    );

    const document = this.toXmlDocument(response);

    if (!document) {
      throw new Error('REST API nevrátilo čitelný MARCXML záznam.');
    }

    const recordNode =
      document.getElementsByTagNameNS(
        'http://www.loc.gov/MARC21/slim',
        'record'
      )[0] ||
      document.getElementsByTagNameNS('*', 'record')[0];

    if (!recordNode) {
      throw new Error('V odpovědi není MARC record.');
    }

    return this.parseMarcRecord(recordNode, mmsId);
  }

  private parseMarcRecord(recordNode: Element, fallbackMmsId: string): BibRecord {
    let mmsId = fallbackMmsId;
    let title = '';
    let author = '';
    let extent = '';
    let isbn = '';
    let issn = '';
    let isSerial = false;

    const leaderNode = recordNode.getElementsByTagNameNS('*', 'leader')[0];
    const leader = leaderNode?.textContent || '';

    if (leader.length > 7) {
      const bibliographicLevel = leader.charAt(7);
      isSerial = bibliographicLevel === 's' || bibliographicLevel === 'i';
    }

    const controlFields = Array.from(
      recordNode.getElementsByTagNameNS('*', 'controlfield')
    );

    for (const field of controlFields) {
      if (field.getAttribute('tag') === '001') {
        mmsId = field.textContent?.trim() || mmsId;
      }
    }

    const dataFields = Array.from(
      recordNode.getElementsByTagNameNS('*', 'datafield')
    );

    for (const field of dataFields) {
      const tag = field.getAttribute('tag');
      const subfields = Array.from(
        field.getElementsByTagNameNS('*', 'subfield')
      );

      if (tag === '245' && !title) {
        const parts: string[] = [];
        for (const subfield of subfields) {
          const code = subfield.getAttribute('code');
          if (code === 'a' || code === 'b' || code === 'n' || code === 'p') {
            const value = subfield.textContent?.trim();
            if (value) {
              parts.push(value);
            }
          }
        }
        title = parts.join(' ');
      }

      if (tag === '100' && !author) {
        author = this.getSubfield(subfields, 'a');
      }

      if (tag === '300' && !extent) {
        extent = this.getSubfield(subfields, 'a');
      }

      if (tag === '020' && !isbn) {
        isbn = this.getSubfield(subfields, 'a');
      }

      if (tag === '022' && !issn) {
        issn = this.getSubfield(subfields, 'a');
      }
    }

    return {
      mmsId,
      title,
      author,
      extent,
      isbn,
      issn,
      isSerial
    };
  }

  private addMatchingItem(
    seed: AnalyticsSeed,
    bib: BibRecord,
    response: any
  ): void {
    const itemList = Array.isArray(response?.item) ? response.item : response?.item ? [response.item] : [];

    for (const item of itemList) {
      const itemData = item?.item_data || {};
      const bibData = item?.bib_data || {};
      const holdingData = item?.holding_data || {};

      const inventoryNumber = String(itemData.inventory_number || '').trim();

      if (inventoryNumber !== seed.inventoryNumber) {
        continue;
      }

      const callNumber =
        itemData.alternative_call_number ||
        holdingData.call_number ||
        holdingData.permanent_call_number ||
        '';

      const location =
        itemData.location?.desc ||
        itemData.location?.value ||
        holdingData.location?.desc ||
        this.code(holdingData.location);

      const materialType =
        itemData.physical_material_type?.value ||
        itemData.physical_material_type?.desc ||
        '';

      const inventoryPrice = itemData.inventory_price ?? '';

      this.items.push({
        inventoryNumber,
        libraryCode: this.code(itemData.library || holdingData.library),
        libraryName: String(itemData.library?.desc || holdingData.library?.desc || this.code(itemData.library || holdingData.library)),
        locationCode: this.code(itemData.location || holdingData.location),
        callNumber: String(callNumber),
        location: String(location),
        mmsId: String(bibData.mms_id || seed.mmsId),
        title: bibData.title || bib.title || '',
        author: bibData.author || bib.author || '',
        extent: bib.extent,
        isbn: bib.isbn,
        issn: bib.issn,
        isSerial: bib.isSerial,
        description: String(itemData.description || ''),
        materialType: String(materialType),
        inventoryDate: String(itemData.inventory_date || ''),
        inventoryPrice: String(inventoryPrice),
        internalNote2: String(itemData.internal_note_2 || ''),
        poLine: String(itemData.po_line || ''),
        acquisitionMethod: '',
        vendor: '',
        invoiceNumber: '',
        barcode: String(itemData.barcode || '')
      });

      return;
    }

    this.warnings.push(
      `${seed.inventoryNumber}: zdroj vrátil MMS ${seed.mmsId}, ale jednotka s tímto přírůstkovým číslem nebyla v REST odpovědi nalezena.`
    );
  }

  private async loadRawItemsForMms(mmsId: string, run: RangeRun): Promise<any> {
    const url =
      `/almaws/v1/bibs/${mmsId}` +
      `/holdings/ALL/items` +
      `?limit=100&format=json`;

    return await this.rangeValue(run, 
      this.restService.call<any>(url)
    );
  }

  private async loadAcquisitionData(
    poLine: string,
    run: RangeRun
  ): Promise<{
    acquisitionMethod: string;
    vendor: string;
    invoiceNumber: string;
  }> {
    const poUrl =
      `/almaws/v1/acq/po-lines/${encodeURIComponent(poLine)}?format=json`;

    const po: any = await this.rangeValue(run, 
      this.restService.call<any>(poUrl)
    );

    const rawMethod =
      po?.acquisition_method?.desc ||
      po?.acquisition_method?.value ||
      '';

    const acquisitionMethod =
      this.translateAcquisitionMethod(String(rawMethod));

    const vendor = String(po?.vendor?.value || '');

    let invoiceNumber = '';

    try {
      const q = `pol_number~${poLine}`;
      const invoiceUrl =
        `/almaws/v1/acq/invoices` +
        `?q=${encodeURIComponent(q)}` +
        `&limit=100&format=json`;

      const invoiceResponse: any = await this.rangeValue(run, 
        this.restService.call<any>(invoiceUrl)
      );

      const invoiceList = invoiceResponse?.invoice || [];
      const numbers = Array.from(
        new Set<string>(
          invoiceList
            .map((invoice: any) => String(invoice?.number || '').trim())
            .filter((number: string) => !!number)
        )
      );

      invoiceNumber = numbers.join(', ');
    } catch (e) {
      this.assertActive(run);
      console.warn(`Nepodařilo se načíst fakturu pro PO line ${poLine}`, e);
    }

    return {
      acquisitionMethod,
      vendor,
      invoiceNumber
    };
  }

  private translateAcquisitionMethod(value: string): string {
    const normalized = value.trim().toUpperCase();

    switch (normalized) {
      case 'PURCHASE':
        return 'Nákup';
      case 'GIFT':
        return 'Dar';
      case 'EXCHANGE':
        return 'Výměna';
      case 'LEGAL DEPOSIT':
      case 'LEGAL_DEPOSIT':
      case 'LEGALDEPOSIT':
        return 'Povinný výtisk';
      case 'NONE':
        return '';
      default:
        return value;
    }
  }

  private isRetroItem(price: string, internalNote2: string): boolean {
    const normalizedPrice = String(price).trim().replace(',', '.');

    if (
      normalizedPrice === '-1' ||
      normalizedPrice === '-1.0' ||
      normalizedPrice === '-1.00'
    ) {
      return true;
    }

    return /Z30-PRICE\s*:\s*-1(?:\.0+)?(?:\s|$)/i
      .test(String(internalNote2 || ''));
  }

  private isJournalLike(item: InventoryItem): boolean {
    const mt = String(item.materialType || '').toUpperCase();

    return (
      !!item.issn ||
      mt.includes('ISSBD') ||
      mt.includes('JOURNAL') ||
      mt.includes('SERIAL') ||
      mt.includes('ISSUE') ||
      mt.includes('CONTINUING')
    );
  }

  getDescription(item: InventoryItem): string {
    const title = this.cleanTitle(item.title);
    const author = this.cleanAuthor(item.author);

    if (this.isJournalLike(item)) {
      const parts: string[] = [];
      if (title) {
        parts.push(title);
      }
      if (item.description && item.description.trim()) {
        parts.push(item.description.trim());
      }
      if (item.issn && item.issn.trim()) {
        parts.push(`ISSN ${item.issn.trim()}`);
      }
      return parts.join(' – ');
    }

    let text = title;
    if (author) {
      text += ` / ${author}`;
    }
    if (item.extent && item.extent.trim()) {
      text += ` – ${item.extent.trim()}`;
    }
    if (item.isbn && item.isbn.trim()) {
      text += ` – ISBN ${item.isbn.trim()}`;
    }
    return text;
  }

  private cleanTitle(value: string): string {
    return String(value || '')
      .trim()
      .replace(/\s*\/+\s*$/, '')
      .trim();
  }

  private cleanAuthor(value: string): string {
    return String(value || '')
      .trim()
      .replace(/[,\s]+$/, '')
      .trim();
  }

  formatDate(value: string): string {
    if (!value) {
      return '';
    }

    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) {
      return value;
    }

    return `${Number(match[3])}.${Number(match[2])}.${match[1]}`;
  }

  formatPrice(value: string): string {
    if (!value) {
      return '';
    }

    const normalized = String(value).trim().replace(',', '.');
    const numberValue = Number(normalized);

    if (Number.isNaN(numberValue)) {
      return value;
    }

    return numberValue.toLocaleString(
      'cs-CZ',
      {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }
    );
  }

  private validateRange(
    from: string,
    to: string
  ): { ok: boolean; message: string } {
    if (!from || !to) {
      return {
        ok: false,
        message: 'Vyplňte přírůstkové číslo OD i DO.'
      };
    }

    const fromMatch = from.match(/^(.*?)(\d+)$/);
    const toMatch = to.match(/^(.*?)(\d+)$/);

    if (!fromMatch || !toMatch) {
      return {
        ok: false,
        message: 'Přírůstkové číslo musí končit číselnou částí.'
      };
    }

    if (fromMatch[1] !== toMatch[1]) {
      return {
        ok: false,
        message: 'Přírůstková čísla OD a DO musí mít stejný prefix.'
      };
    }

    if (fromMatch[2].length !== toMatch[2].length) {
      return {
        ok: false,
        message: 'Číselná část přírůstkového čísla OD a DO musí mít stejnou délku.'
      };
    }

    const fromNumber = Number(fromMatch[2]);
    const toNumber = Number(toMatch[2]);

    if (toNumber < fromNumber) {
      return {
        ok: false,
        message: 'Přírůstkové číslo DO nesmí být menší než OD.'
      };
    }

    const count = toNumber - fromNumber + 1;

    if (count > 1000) {
      return {
        ok: false,
        message: 'Rozsah může obsahovat maximálně 1000 přírůstkových čísel.'
      };
    }

    return { ok: true, message: '' };
  }

  printReport(): void {
    if (this.items.length === 0 || this.creatingPdf) {
      return;
    }

    this.errorMessage = '';
    this.creatingPdf = true;

    try {
      const portrait = this.printOrientation === 'portrait';
      const orientation: 'portrait' | 'landscape' =
        portrait ? 'portrait' : 'landscape';
      const itemsPerPage = 10;

      const pageChunks: InventoryItem[][] = [];
      for (let i = 0; i < this.items.length; i += itemsPerPage) {
        pageChunks.push(this.items.slice(i, i + itemsPerPage));
      }

      const printWindow = window.open('', '_blank');
      if (!printWindow) {
        throw new Error('Prohlížeč zablokoval otevření tiskového okna.');
      }

      const pagesHtml = pageChunks
        .map((chunk, index) =>
          this.buildPdfPageHtml(
            chunk,
            index + 1,
            pageChunks.length,
            orientation
          )
        )
        .join('');

      const pageSize = portrait ? 'A4 portrait' : 'A4 landscape';

      printWindow.document.open();
      printWindow.document.write(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Přírůstkový seznam</title>
<style>
  @page { size: ${pageSize}; margin: 0; }
  html, body { margin: 0; padding: 0; background: #fff; }
  .screen-only {
    box-sizing: border-box;
    max-width: 1123px;
    margin: 10px auto;
    padding: 0 12px;
    text-align: right;
  }
  .screen-only button {
    font: 14px Arial, Helvetica, sans-serif;
    padding: 7px 14px;
    cursor: pointer;
  }
  .pdf-page {
    page-break-after: always;
    break-after: page;
    margin: 0 auto;
  }
  .pdf-page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  @media print {
    .screen-only { display: none !important; }
  }
</style>
</head>
<body>
<div class="screen-only"><button id="print-button" type="button">Tisk</button></div>
${pagesHtml}
</body>
</html>`);
      printWindow.document.close();

      const printButton = printWindow.document.getElementById('print-button');
      if (printButton) {
        printButton.addEventListener('click', () => {
          printWindow.focus();
          printWindow.print();
        });
      }

      setTimeout(() => printWindow.focus(), 150);
      this.resultMessage =
        `Otevřel se náhled tisku (${portrait ? 'na výšku' : 'na šířku'}): ` +
        `${pageChunks.length} stran, ${this.items.length} jednotek.`;

    } catch (e: any) {
      this.errorMessage =
        `Tisk se nepodařilo připravit: ${e?.message || String(e)}`;
      console.error(e);
    } finally {
      this.creatingPdf = false;
    }
  }

  private buildPdfPageHtml(
    items: InventoryItem[],
    pageNumber: number,
    pageCount: number,
    orientation: 'portrait' | 'landscape'
  ): string {
    if (orientation === 'portrait') {
      return this.buildPortraitPdfPageHtml(items, pageNumber, pageCount);
    }

    return this.buildLandscapePdfPageHtml(items, pageNumber, pageCount);
  }

  private buildLandscapePdfPageHtml(
    items: InventoryItem[],
    pageNumber: number,
    pageCount: number
  ): string {
    const rows = items.map(item => `
      <tr>
        <td class="nowrap">${this.escapeHtml(item.inventoryNumber)}</td>
        <td class="description">${this.escapeHtml(this.getDescription(item))}</td>
        <td>${this.escapeHtml(item.callNumber)}</td>
        <td>${this.escapeHtml(item.location)}</td>
        <td class="nowrap">${this.escapeHtml(item.mmsId)}</td>
        <td>${this.escapeHtml(item.acquisitionMethod)}</td>
        <td class="price nowrap">${this.escapeHtml(this.formatPrice(item.inventoryPrice))}</td>
        <td class="nowrap">${this.escapeHtml(this.formatDate(item.inventoryDate))}</td>
        <td>${this.escapeHtml(item.invoiceNumber)}</td>
        <td>${this.escapeHtml(item.vendor)}</td>
      </tr>
    `).join('');

    return `
      <div class="pdf-page">
        <style>
          .pdf-page { box-sizing: border-box; width: 1123px; height: 794px; padding: 30px 26px; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; overflow: hidden; }
          .pdf-header { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 14px; }
          .pdf-header h1 { margin: 0; font-size: 22px; line-height: 1.1; }
          .pdf-institution { margin-top: 4px; font-size: 12px; }
          .pdf-meta { font-size: 12px; text-align: right; line-height: 1.35; }
          table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 10px; line-height: 1.18; }
          th, td { box-sizing: border-box; border: 1px solid #888; padding: 5px 5px; vertical-align: top; overflow-wrap: anywhere; }
          th { font-weight: 700; text-align: left; background: #f2f2f2; }
          tbody tr { height: 66px; }
          .nowrap { white-space: nowrap; }
          .price { text-align: right; }
          .description { line-height: 1.18; }
          .c1 { width: 9%; } .c2 { width: 27%; } .c3 { width: 6%; } .c4 { width: 9%; } .c5 { width: 12%; }
          .c6 { width: 9%; } .c7 { width: 6%; } .c8 { width: 8%; } .c9 { width: 7%; } .c10 { width: 7%; }
        </style>

        <div class="pdf-header">
          <div>
            <h1>Přírůstkový seznam</h1>
            ${this.institutionName ? `<div class="pdf-institution">${this.escapeHtml(this.institutionName)}</div>` : ''}
          </div>
          <div class="pdf-meta">
            <div>${this.escapeHtml(this.loadedFrom)} - ${this.escapeHtml(this.loadedTo)}</div>
            ${this.filterLabel ? `<div>${this.escapeHtml(this.filterLabel)}</div>` : ''}
            <div>Strana ${pageNumber} / ${pageCount}</div>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th class="c1">Přír. číslo</th>
              <th class="c2">Popisné údaje</th>
              <th class="c3">Signatura</th>
              <th class="c4">Pracoviště</th>
              <th class="c5">MMS ID</th>
              <th class="c6">Způsob pořízení</th>
              <th class="c7">Cena</th>
              <th class="c8">Datum přír. čísla</th>
              <th class="c9">Číslo faktury</th>
              <th class="c10">Dodavatel</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  private buildPortraitPdfPageHtml(
    items: InventoryItem[],
    pageNumber: number,
    pageCount: number
  ): string {
    const records = items.map(item => `
      <div class="portrait-item">
        <div class="portrait-top">
          <div class="inventory">${this.escapeHtml(item.inventoryNumber)}</div>
          <div class="call">${this.escapeHtml(item.callNumber)}</div>
          <div class="location">${this.escapeHtml(item.location)}</div>
        </div>

        <div class="portrait-content">
          <div class="portrait-description">
            ${this.escapeHtml(this.getDescription(item))}
          </div>

          <div class="portrait-meta">
            <div><span class="label">MMS ID:</span> ${this.escapeHtml(item.mmsId)}</div>
            <div><span class="label">Datum:</span> ${this.escapeHtml(this.formatDate(item.inventoryDate))}</div>
            <div><span class="label">Způsob pořízení:</span> ${this.escapeHtml(item.acquisitionMethod)}</div>
            <div><span class="label">Cena:</span> ${this.escapeHtml(this.formatPrice(item.inventoryPrice))}</div>
            <div><span class="label">Faktura:</span> ${this.escapeHtml(item.invoiceNumber)}</div>
            <div><span class="label">Dodavatel:</span> ${this.escapeHtml(item.vendor)}</div>
          </div>
        </div>
      </div>
    `).join('');

    return `
      <div class="pdf-page portrait-page">
        <style>
          .pdf-page { box-sizing: border-box; width: 794px; height: 1123px; padding: 30px 34px 28px 34px; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; overflow: hidden; }
          .pdf-header { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid #777; }
          .pdf-header h1 { margin: 0; font-size: 27px; line-height: 1.08; }
          .pdf-institution { margin-top: 4px; font-size: 12px; }
          .pdf-meta { font-size: 12px; text-align: right; line-height: 1.35; }
          .portrait-list { width: 100%; }
          .portrait-item { box-sizing: border-box; height: 96px; padding: 5px 0 5px 0; border-bottom: 1px solid #aaa; font-size: 10px; line-height: 1.15; break-inside: avoid; overflow: hidden; }
          .portrait-top { display: grid; grid-template-columns: 128px 138px minmax(0, 1fr); column-gap: 8px; margin-bottom: 2px; align-items: baseline; }
          .portrait-top .inventory { font-size: 11px; font-weight: 700; white-space: nowrap; }
          .portrait-top .call { font-weight: 600; overflow-wrap: anywhere; word-break: break-word; }
          .portrait-top .location { font-weight: 600; overflow-wrap: anywhere; word-break: break-word; }
          .portrait-top .location { font-size: 9.5px; }
          .portrait-content { display: grid; grid-template-columns: minmax(0, 1fr) 215px; column-gap: 10px; }
          .portrait-description { font-size: 10.5px; line-height: 1.14; overflow-wrap: anywhere; }
          .portrait-meta { font-size: 9.5px; line-height: 1.16; }
          .portrait-meta .label { font-weight: 700; }
        </style>

        <div class="pdf-header">
          <div>
            <h1>Přírůstkový seznam</h1>
            ${this.institutionName ? `<div class="pdf-institution">${this.escapeHtml(this.institutionName)}</div>` : ''}
          </div>
          <div class="pdf-meta">
            <div>${this.escapeHtml(this.loadedFrom)} - ${this.escapeHtml(this.loadedTo)}</div>
            ${this.filterLabel ? `<div>${this.escapeHtml(this.filterLabel)}</div>` : ''}
            <div>Strana ${pageNumber} / ${pageCount}</div>
          </div>
        </div>

        <div class="portrait-list">
          ${records}
        </div>
      </div>
    `;
  }

  private toXmlDocument(value: any): XMLDocument | null {
    if (!value) {
      return null;
    }

    if (value instanceof Document) {
      return value as XMLDocument;
    }

    if (value instanceof Element) {
      const xml = new XMLSerializer().serializeToString(value);
      return this.parseXmlString(xml);
    }

    if (typeof value === 'string') {
      return this.parseXmlString(value);
    }

    // Některé XML odpovědi mohou být zabalené do vlastnosti record/ResultXml.
    const candidate =
      value?.record ??
      value?.bib?.record ??
      value?.report?.QueryResult?.ResultXml ??
      null;

    if (candidate instanceof Element) {
      const xml = new XMLSerializer().serializeToString(candidate);
      return this.parseXmlString(xml);
    }

    if (typeof candidate === 'string') {
      const parsed = this.parseXmlString(candidate);
      if (parsed) {
        return parsed;
      }
    }

    // CloudAppRestService může XML z Alma Analytics (a někdy i jiné XML
    // endpointy) vrátit zabalené např. jako { entities: ["<QueryResult>…"] }.
    // Projdeme proto odpověď rekurzivně a vezmeme první platný XML řetězec.
    const seen = new Set<any>();

    const findXml = (node: any): XMLDocument | null => {
      if (node === null || node === undefined) {
        return null;
      }

      if (typeof node === 'string') {
        const text = node.trim();
        if (!text.startsWith('<')) {
          return null;
        }
        return this.parseXmlString(text);
      }

      if (node instanceof Document) {
        return node as XMLDocument;
      }

      if (node instanceof Element) {
        const xml = new XMLSerializer().serializeToString(node);
        return this.parseXmlString(xml);
      }

      if (typeof node !== 'object' || seen.has(node)) {
        return null;
      }
      seen.add(node);

      if (Array.isArray(node)) {
        for (const item of node) {
          const parsed = findXml(item);
          if (parsed) {
            return parsed;
          }
        }
        return null;
      }

      for (const key of Object.keys(node)) {
        const parsed = findXml(node[key]);
        if (parsed) {
          return parsed;
        }
      }

      return null;
    };

    return findXml(value);
  }

  private parseXmlString(xml: string): XMLDocument | null {
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    if (document.querySelector('parsererror')) {
      return null;
    }
    return document;
  }

  private getXmlChildText(row: Element, localName: string): string {
    const node = row.getElementsByTagNameNS('*', localName)[0];
    return node?.textContent?.trim() || '';
  }

  private getSubfield(subfields: Element[], code: string): string {
    for (const subfield of subfields) {
      if (subfield.getAttribute('code') === code) {
        return subfield.textContent?.trim() || '';
      }
    }
    return '';
  }

  private escapeXml(value: string): string {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  private escapeHtml(value: string): string {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
}
