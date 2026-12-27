package domain

import "testing"

func TestArticleDOI(t *testing.T) {
	for raw, want := range map[string]string{
		"https://doi.org/10.1234/Ab(C)?source=test#foo":                "10.1234/ab(c)",
		"http://dx.doi.org/10.1234%2FTHING":                            "10.1234/thing",
		"https://link.springer.com/article/10.1007/s00199-026-01763-8": "10.1007/s00199-026-01763-8",
		"https://doi.org.evil.test/10.1234/not-real":                   "",
		"https://example.org/?url=https://doi.org/10.1234/abc":         "",
		"https://doi.org/10.1/x":                                       "",
		"https://doi.org/10.1234/":                                     "",
		"https://doi.org/10.1234/abc%20def":                            "",
		"https://link.springer.com/books/10.1234/other":                "",
	} {
		if got := ArticleDOI(raw); got != want {
			t.Errorf("%s: got %q want %q", raw, got, want)
		}
	}
}

func TestJournalSourceRouting(t *testing.T) {
	for raw, want := range map[string]bool{
		"https://rsshub.rssforever.com/openalex/S62957338":                                true,
		"https://rsshub.app/openalex/S123/":                                               true,
		"https://rsshub.rssforever.com/news":                                              false,
		"https://rsshub.app/openalex/S123/extra":                                          false,
		"https://anything.example/openalex/S123":                                          false,
		"https://ideas.repec.org/s/bin/bpeajo.html":                                       true,
		"https://ideas.repec.org/top/":                                                    false,
		"https://aisel.aisnet.org/misq/recent.rss":                                        true,
		"https://econtheory.org/ojs/rss/article.rss":                                      true,
		"https://econtheory.org.evil.test/ojs/rss/article.rss":                            false,
		"https://sage.cnpereading.com/toc/JMX":                                            true,
		"https://rss-bridge.org/bridge01/?url=https://econtheory.org/ojs/rss/article.rss": false,
	} {
		if got := DetectContentKind(raw, nil, nil) == ContentKindLiterature; got != want {
			t.Errorf("classification %q: %v", raw, got)
		}
	}
}

func TestSupplementsOnlyUseVerifiedPublicRoutes(t *testing.T) {
	if len(springerSources) != 23 {
		t.Fatalf("review verified mappings if changing list: %d", len(springerSources))
	}
	for _, raw := range []string{
		"https://link.springer.com/search.rss?facet-content-type=Article&facet-journal-id=10887&query=private",
		"https://link.springer.com/search.rss?facet-journal-id=10887&facet-journal-id=10551&facet-content-type=Article",
		"https://link.springer.com/search.rss?facet-journal-id=999999&facet-content-type=Article",
		"https://rss.cnki.net/knavi/rss/QSZZ",
		"https://rsshub.rssforever.com/openalex/S62957338?token=x",
		"https://econtheory.org.evil.test/ojs/rss/article.rss",
	} {
		if src := JournalSourceFor(raw); src.Provider != "" {
			t.Errorf("unexpected supplement for %s: %+v", raw, src)
		}
	}
}
