package billing

// MonthlyListUSD is a catalog estimate, never a claim about collected cash.
// Historical or unrecognized prices stay unknown.
func (s *Service) MonthlyListUSD(plan, price string) (float64, bool) {
	if s == nil || price == "" {
		return 0, false
	}
	id, period := s.catalogPlanForPrice(price)
	p, ok := GetPlanConfig(id)
	if !ok || id != plan {
		return 0, false
	}
	if period == "annual" {
		return float64(p.AnnualPriceUSD) / 12, true
	}
	return float64(p.MonthlyPriceUSD), true
}
