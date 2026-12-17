## 2.6.1

- Location selectors show the location code in parentheses.
- Added cancellation of range loading with immediate restart; cancelled requests cannot update the new run.
- Dependency files are updated separately in the tested local installation.

## 2.6.0

- Added optional library and physical location filters before and after loading a range.
- Filters use Alma codes; location choices depend on the selected library.
- Loaded results are retained in memory; changing filters does not repeat item, SRU or Analytics retrieval.
- Configuration API failures fall back to options from loaded items.
- Print output uses the loaded range and selected filters in both orientations.

## 2.5.0

- Added a selectable source: **SRU** or **Alma Analytics**.
- **SRU is now the default source**, so institutions do not need to create a dedicated Analytics report.
- Added automatic discovery of the institution's Inventory Number SRU index via SRU Explain.
- Added authenticated SRU support through the Ex Libris generic Cloud App proxy using `X-Proxy-Auth`.
- SRU range searches use each complete requested inventory number with a trailing `*`, batched with `OR`.
- Exact requested inventory numbers are verified through the Alma REST API after SRU retrieval.
- Analytics remains available as an alternative and keeps the existing prompted-report workflow.
- Existing REST-based item, bibliographic and acquisition enrichment is retained.
- Browser print workflow remains unchanged.

## 2.4.1

- Changed the application title to the bilingual form **Přírůstkový seznam – Accession List**.
- Replaced generated/downloaded PDF output with a browser print preview using the standard **Print** button; the browser dialog can still save as PDF.
- Landscape/portrait selection and 10 records per page are preserved.

## [2.4.0] - 2026-09-09

### Added
- Added a PDF format selector with A4 landscape and A4 portrait output.
- Added a compact portrait layout inspired by the previous accession-list print format.

### Changed
- In the landscape table, moved `Popisné údaje` directly after `Přír. číslo`.
- Portrait output keeps all acquisition fields while using a compact record-by-record layout.
- PDF filenames now indicate whether the output is `na-sirku` or `na-vysku`.

### Notes
- In portrait PDF layout, widened the `Signatura` area so longer call numbers fit more reliably within the printable page width.
- Both landscape and portrait PDF layouts use 10 records per A4 page.
- Journal/serial descriptions continue to include the item description and ISSN from MARC 022 when available.
- Data retrieval, Analytics configuration, institution restriction and application language were not changed.

## [2.3.0] - 2026-09-09

### Changed
- Added English and Czech localized metadata for the Cloud App title, subtitle, and description.
- Standardized package name and package description.
- Added full English and Czech README documentation.
- Updated the documented application version to 2.3.0.
- Kept the application license consistently under MIT.

### Notes
- No functional changes were made to accession-list generation or PDF output.

## [2.2.0] - 2026-09-08

### Changed
- Restricted the Cloud App to Czech Technical University in Prague.
- Changed the Cloud App ID to `skopeant/prirustkovy-seznam`.
- Updated repository and license references.
- Updated package metadata to version 2.2.0.
- Added a `tar` 7.5.22 override for dependency security.
- Documented the Analytics Administrator requirement.

### Verified
- Production build verified with ECA.

## [2.1.0] - 2026-09-08

### Added
- Inventory number range search.
- Institution-configured Alma Analytics report.
- Bibliographic, item and acquisition data retrieval.
- PDF generation.
- Institution-wide configuration.
