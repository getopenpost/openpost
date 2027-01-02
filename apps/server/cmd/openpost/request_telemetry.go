package main

import "strings"

const unmatchedRequestRoute = "unmatched"

func normalizedRequestRoute(route string) string {
	route = strings.TrimSpace(route)
	if route == "" {
		return unmatchedRequestRoute
	}
	return route
}
