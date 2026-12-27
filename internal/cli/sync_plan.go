package cli

import "slices"

// Plan only. Keep first-sync policy, reconciliation and creation separate
// from the commands that actually touch either task list.
func planDidaSync(project *DidaProjectState, local []DidaSyncTask, remote []didaTask, direction, seed string, result *DidaSyncResult) ([]DidaSyncAction, error) {
	actions := make([]DidaSyncAction, 0)
	if len(project.Links) == 0 {
		initial, err := initialDidaSide(local, remote, direction, seed)
		if err != nil || initial == "" {
			return nil, err
		}
		result.Seed = initial
		switch initial {
		case "reflow":
			direction = "push"
		case "dida":
			direction = "pull"
		default:
			return nil, usage("--seed must be reflow or dida, got %q", initial)
		}
	} else {
		actions = reconcileDidaLinks(project.Links, local, remote, direction)
	}
	if direction != "pull" {
		for _, task := range sortedQuickTasks(local) {
			if task.Completed || project.Links[task.ID] != nil {
				continue
			}
			actions = append(actions, DidaSyncAction{Action: "create_dida", ReflowID: task.ID, Title: task.Title, local: &task})
		}
	}
	if direction != "push" {
		actions = append(actions, unlinkedDidaTasks(project.Links, remote)...)
	}
	return actions, nil
}

func initialDidaSide(local []DidaSyncTask, remote []didaTask, direction, seed string) (string, error) {
	hasLocal := slices.ContainsFunc(local, func(task DidaSyncTask) bool { return !task.Completed })
	hasRemote := slices.ContainsFunc(remote, func(task didaTask) bool { return task.Status != -1 && task.Status != 2 })
	switch {
	case !hasLocal && !hasRemote:
		return "", nil
	case direction == "push":
		return "reflow", nil
	case direction == "pull":
		return "dida", nil
	case seed != "":
		return seed, nil
	case !hasLocal:
		return "dida", nil
	case !hasRemote:
		return "reflow", nil
	default:
		return "", usage("both ReFlow and the Dida list already contain open tasks; " +
			"choose --seed reflow or --seed dida for the first merge")
	}
}

func unlinkedDidaTasks(links map[string]*didaLink, remote []didaTask) []DidaSyncAction {
	linked := make(map[string]bool, len(links))
	for _, link := range links {
		linked[link.DidaID] = true
	}
	var actions []DidaSyncAction
	for _, task := range sortedDidaTasks(remote) {
		if linked[task.ID] || task.Status == 2 {
			continue
		}
		if task.Status == -1 {
			actions = append(actions, abandonedTask("", task.ID, task.Title))
			continue
		}
		actions = append(actions, DidaSyncAction{Action: "create_reflow", DidaID: task.ID, Title: task.Title, remote: &task})
	}
	return actions
}

func abandonedTask(localID, remoteID, title string) DidaSyncAction {
	return DidaSyncAction{Action: "skip", ReflowID: localID, DidaID: remoteID, Title: title, Reason: "Dida task is abandoned (status -1)"}
}

func reconcileDidaLinks(links map[string]*didaLink, local []DidaSyncTask, remote []didaTask, direction string) []DidaSyncAction {
	locals := make(map[string]DidaSyncTask, len(local))
	remotes := make(map[string]didaTask, len(remote))
	for _, task := range local {
		locals[task.ID] = task
	}
	for _, task := range remote {
		remotes[task.ID] = task
	}
	actions := make([]DidaSyncAction, 0)
	for _, id := range sortedLinkIDs(links) {
		link := links[id]
		if link == nil {
			delete(links, id)
			continue
		}
		l, hasLocal := locals[id]
		r, hasRemote := remotes[link.DidaID]
		switch {
		case !hasLocal && !hasRemote:
			delete(links, id)
		case !hasLocal || !hasRemote:
			action := DidaSyncAction{Action: "orphan", ReflowID: id, DidaID: link.DidaID, Title: firstNonEmpty(l.Title, r.Title), Reason: "Dida task is missing; ReFlow copy left untouched"}
			if !hasLocal {
				action.Reason = "ReFlow task is missing; Dida copy left untouched"
			}
			actions = append(actions, action)
		case r.Status == -1:
			actions = append(actions, abandonedTask(id, link.DidaID, l.Title))
		case l.Completed || r.Status == 2:
			// Completed tasks stay linked for history but cannot be reopened by sync.
			continue
		default:
			if action := didaUpdate(*link, l, r, direction); action.Action != "" {
				actions = append(actions, action)
			}
		}
	}
	return actions
}

func didaUpdate(link didaLink, local DidaSyncTask, remote didaTask, direction string) DidaSyncAction {
	left, right := localSnapshot(local), remoteSnapshot(remote, local.Tags)
	changedLocal := snapshotHash(left) != link.ReflowHash
	changedRemote := snapshotHash(right) != link.DidaHash
	if !changedLocal && !changedRemote {
		return DidaSyncAction{}
	}
	// A one-sided change in merge mode must still propagate even when the
	// visible fields converge. Preserve the mapping/hash update semantics.
	if (direction == "push" || direction == "pull" || (changedLocal && changedRemote)) && sameSnapshot(left, right) {
		return DidaSyncAction{}
	}
	a := DidaSyncAction{ReflowID: local.ID, DidaID: link.DidaID, Title: local.Title, local: &local, remote: &remote}
	switch {
	case direction == "push":
		a.Action = "update_dida"
	case direction == "pull":
		a.Action, a.Title = "update_reflow", remote.Title
	case changedLocal && changedRemote:
		a.Action = "conflict_keep_reflow"
	case changedLocal:
		a.Action = "update_dida"
	default:
		a.Action, a.Title = "update_reflow", remote.Title
	}
	return a
}
