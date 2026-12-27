package domain

import (
	"net/url"
	"strings"
)

// JournalSource is resolved from the subscription's original URL, never an
// endpoint supplied by an API request or an imported document.
type JournalSource struct {
	Provider string
	ISSN     string
	DOIStem  string
}

// One mapping per verified journal, not per Springer search. The ISSNs were
// checked against a published DOI for each journal and its Crossref works list.
var springerSources = map[string]JournalSource{
	"10058": {"crossref", "1434-4742", "10.1007/s10058-"}, // Review of Economic Design
	"10290": {"crossref", "1610-2878", "10.1007/s10290-"}, // Review of World Economics
	"10479": {"crossref", "0254-5330", "10.1007/s10479-"}, // Annals of Operations Research
	"10551": {"crossref", "0167-4544", "10.1007/s10551-"}, // Journal of Business Ethics
	"10640": {"crossref", "0924-6460", "10.1007/s10640-"}, // Environmental and Resource Economics
	"10660": {"crossref", "1389-5753", "10.1007/s10660-"}, // Electronic Commerce Research
	"10797": {"crossref", "0927-5940", "10.1007/s10797-"}, // International Tax and Public Finance
	"10887": {"crossref", "1381-4338", "10.1007/s10887-"}, // Journal of Economic Growth
	"11123": {"crossref", "0895-562X", "10.1007/s11123-"}, // Journal of Productivity Analysis
	"11127": {"crossref", "0048-5829", "10.1007/s11127-"}, // Public Choice
	"11146": {"crossref", "0895-5638", "10.1007/s11146-"}, // The Journal of Real Estate Finance and Economics
	"11149": {"crossref", "0922-680X", "10.1007/s11149-"}, // Journal of Regulatory Economics
	"11151": {"crossref", "0889-938X", "10.1007/s11151-"}, // Review of Industrial Organization
	"11166": {"crossref", "0895-5646", "10.1007/s11166-"}, // Journal of Risk and Uncertainty
	"11238": {"crossref", "0040-5833", "10.1007/s11238-"}, // Theory and Decision
	"148":   {"crossref", "0933-1433", "10.1007/s00148-"}, // Journal of Population Economics
	"181":   {"crossref", "0377-7332", "10.1007/s00181-"}, // Empirical Economics
	"182":   {"crossref", "0020-7276", "10.1007/s00182-"}, // International Journal of Game Theory
	"199":   {"crossref", "0938-2259", "10.1007/s00199-"}, // Economic Theory
	"355":   {"crossref", "0176-1714", "10.1007/s00355-"}, // Social Choice and Welfare
	"41267": {"crossref", "0047-2506", "10.1057/s41267-"}, // Journal of International Business Studies
	"41308": {"crossref", "2041-4161", "10.1057/s41308-"}, // IMF Economic Review
	"712":   {"crossref", "0931-8658", "10.1007/s00712-"}, // Journal of Economics
}

const WileyTheoreticalEconomics = "https://onlinelibrary.wiley.com/feed/15557561/most-recent"

// Only exact public routes qualify. Keep free-text searches, credentials,
// query parameters and unrelated bridge routes out of alternate lookups.
var fixedJournalSources = map[string]JournalSource{
	"www.cambridge.org/core/rss/product/id/63F95CACEB87F6CB4033900B0144DEB2": {"crossref", "0266-4666", "10.1017/s02664666"},
	"www.cambridge.org/core/rss/product/id/FB35548FF614F4556E96D01FA2CB412E": {"crossref", "0022-1090", "10.1017/s00221090"},
	"rsshub.app/openalex/S62957338":                                          {"crossref", "0022-166X", "10.3368/jhr."},
	"econtheory.org/ojs/rss/article.rss":                                     {Provider: "wiley", ISSN: "1555-7561"},
	"rss.cnki.net/knavi/rss/QUSI":                                            {Provider: "qiushi"},
}

func JournalSourceFor(raw string) JournalSource {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Scheme != "https" || u.Port() != "" {
		return JournalSource{}
	}
	host, path := strings.ToLower(u.Hostname()), u.Path
	switch host {
	case "link.springer.com":
		return springerSource(u)
	case "rsshub.app", "rsshub.rssforever.com":
		host, path = "rsshub.app", strings.TrimSuffix(path, "/")
	case "www.econtheory.org":
		host = "econtheory.org"
	}
	if u.RawQuery != "" || !strings.HasPrefix(path, "/") {
		return JournalSource{}
	}
	return fixedJournalSources[host+path]
}

func springerSource(u *url.URL) JournalSource {
	values, err := url.ParseQuery(u.RawQuery)
	if err != nil || u.Path != "/search.rss" || values.Get("facet-content-type") != "Article" {
		return JournalSource{}
	}
	for key, fields := range values {
		if len(fields) != 1 {
			return JournalSource{}
		}
		switch key {
		case "channel-name", "facet-journal-id", "facet-content-type":
		default:
			return JournalSource{}
		}
	}
	return springerSources[values.Get("facet-journal-id")]
}

// Some issue feeds return valid XML even when all publication dates
// considerably predate the available online-first articles.
func (s JournalSource) CheckPublicationDate() bool {
	return s.Provider == "wiley" || s.Provider == "qiushi" || strings.HasPrefix(s.DOIStem, "10.1017/")
}
