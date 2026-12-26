package aiusage

import (
	"context"
	"time"
)

type SpendTotals struct {
	Calls        int64 `json:"calls"`
	Unpriced     int64 `json:"unpriced" doc:"Calls with no known price, excluded from the cost sum"`
	CostMicrousd int64 `json:"cost_microusd" doc:"Sum of known and estimated charges in millionths of a US dollar"`
}

type SpendRow struct {
	SpendTotals
	Label  string `json:"label" doc:"Feature, user email, model or UTC date, empty for an unattributed call"`
	UserID string `json:"user_id,omitempty"`
}

type SpendReport struct {
	SpendTotals
	Groups int        `json:"groups" doc:"Total groups before pagination"`
	Rows   []SpendRow `json:"rows" nullable:"false"`
}

// Workflow routing writes both a workflow receipt and a decision call. Prefer the
// decision when present, including when a worker lost its lease before finalizing.
const spendQuery = `
WITH calls AS (
 SELECT created_at AT TIME ZONE 'UTC' AS instant, user_id,
        CASE WHEN operation='assistant' AND run_id LIKE 'repurpose:%' THEN 'find_clips'
             WHEN operation IN ('generate','edit','fill') THEN 'image_' || operation
             ELSE operation END AS feature,
        coalesce(nullif(model,''),requested_model) AS model, cost_microusd AS cost
 FROM editor_ai_calls
 UNION ALL
 SELECT created_at,user_id,CASE feature WHEN 'workflows' THEN operation WHEN 'publication_builder' THEN 'post_builder'
             WHEN 'draft_suggestion' THEN 'post_draft' WHEN 'meme_suggestions' THEN 'meme' ELSE feature END,
        coalesce(nullif(model,''),requested_model),cost_microusd
 FROM decision_ai_calls
 UNION ALL
 SELECT w.created_at AT TIME ZONE 'UTC',w.user_id,w.kind,w.model,round(w.cost_usd::numeric * 1000000)::bigint
 FROM workflow_ai_usage w
 WHERE NOT EXISTS (
   SELECT 1 FROM decision_ai_calls d WHERE d.workspace_id=w.workspace_id
    AND d.feature='workflows' AND d.attempt_key=w.id
 )
), buckets AS (
 SELECT CASE ? WHEN 'user' THEN coalesce(user_id,'') WHEN 'day' THEN to_char(instant AT TIME ZONE 'UTC','YYYY-MM-DD')
              WHEN 'model' THEN model ELSE feature END AS bucket, cost
 FROM calls WHERE instant >= ? AND instant < ? AND (? = '' OR user_id = ?)
), grouped AS (
 SELECT bucket,count(*) AS calls,count(*)-count(cost) AS unpriced,coalesce(sum(cost),0) AS cost_microusd
 FROM buckets GROUP BY GROUPING SETS ((bucket),())
), ranked AS (
 SELECT *,count(bucket) OVER () AS groups,
        row_number() OVER (ORDER BY bucket IS NOT NULL, CASE WHEN ?='day' THEN bucket END DESC,
                           cost_microusd DESC,calls DESC,bucket) - 1 AS position
 FROM grouped
)
SELECT bucket,calls,unpriced,cost_microusd,groups,coalesce(u.email,bucket) AS label
FROM ranked LEFT JOIN users u ON ?='user' AND u.id=bucket
WHERE position=0 OR position BETWEEN ? AND ?
ORDER BY position`

func (s *Service) Spend(ctx context.Context, now time.Time, days int, group, userID string, page int) (SpendReport, error) {
	end := now.UTC().Truncate(24*time.Hour).AddDate(0, 0, 1)
	start := end.AddDate(0, 0, -days)
	var result []struct {
		SpendTotals
		Bucket string
		Label  string
		Groups int
	}
	if err := s.db.NewRaw(spendQuery, group, start, end, userID, userID, group, group, (page-1)*20+1, page*20).Scan(ctx, &result); err != nil {
		return SpendReport{}, err
	}
	report := SpendReport{SpendTotals: result[0].SpendTotals, Groups: result[0].Groups, Rows: make([]SpendRow, 0, len(result)-1)}
	for _, item := range result[1:] {
		row := SpendRow{SpendTotals: item.SpendTotals, Label: item.Label}
		if group == "user" {
			row.UserID = item.Bucket
		}
		report.Rows = append(report.Rows, row)
	}
	return report, nil
}
