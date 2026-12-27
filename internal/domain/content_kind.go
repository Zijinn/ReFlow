package domain

import (
	"net/url"
	"strings"
)

// Content kinds distinguish scholarly sources from casual subscriptions so the
// timeline can offer a literature-only scope and readers can render academic
// metadata differently.
const (
	ContentKindGeneral    = "general"
	ContentKindLiterature = "literature"
	ContentKindVideo      = "video"
	ContentKindSocial     = "social"
)

var literatureHosts = []string{
	"nature.com", "science.org", "sciencemag.org", "cell.com", "plos.org",
	"arxiv.org", "biorxiv.org", "medrxiv.org", "ssrn.com",
	"pubmed.ncbi.nlm.nih.gov", "ncbi.nlm.nih.gov",
	"springer.com", "link.springer.com", "wiley.com", "onlinelibrary.wiley.com",
	"sciencedirect.com", "elsevier.com", "ieee.org", "ieeexplore.ieee.org",
	"acm.org", "dl.acm.org", "jstor.org", "tandfonline.com", "sagepub.com",
	"academic.oup.com", "frontiersin.org", "mdpi.com", "acs.org", "pubs.acs.org",
	"pubs.rsc.org", "rsc.org", "iop.org", "iopscience.iop.org", "aps.org",
	"journals.aps.org", "annualreviews.org", "aip.scitation.org", "scitation.org",
	"cnki.net", "wanfangdata.com.cn", "semanticscholar.org",
}

var videoHosts = []string{
	"bilibili.com", "youtube.com", "youtu.be",
}

var socialHosts = []string{
	"x.com", "twitter.com", "weibo.com", "zhihu.com", "reddit.com", "v2ex.com",
}

// Each URL is parsed once. Journal classification has precedence even if
// the other URL belongs to a social or video platform.
func DetectContentKind(feedURL string, siteURL *string, entries []ParsedEntry) string {
	doiCount := 0
	for _, entry := range entries {
		if entry.DOI != nil && *entry.DOI != "" {
			doiCount++
		}
	}
	if HasJournalDOIs(doiCount, len(entries)) {
		return ContentKindLiterature
	}
	var hosts []string
	for _, raw := range []*string{&feedURL, siteURL} {
		if raw == nil {
			continue
		}
		parsed, err := url.Parse(*raw)
		if err != nil {
			continue
		}
		if isJournalSource(parsed) {
			return ContentKindLiterature
		}
		hosts = append(hosts, strings.ToLower(parsed.Hostname()))
	}
	for _, group := range []struct {
		kind  string
		names []string
	}{
		{ContentKindLiterature, literatureHosts},
		{ContentKindVideo, videoHosts},
		{ContentKindSocial, socialHosts},
	} {
		if matchesDomain(hosts, group.names) {
			return group.kind
		}
	}
	return ContentKindGeneral
}

func matchesDomain(hosts, domains []string) bool {
	for _, host := range hosts {
		for _, domain := range domains {
			if host == domain || strings.HasSuffix(host, "."+domain) {
				return true
			}
		}
	}
	return false
}

func HasJournalDOIs(count, total int) bool { return count >= 2 || (total > 0 && count*2 >= total) }
