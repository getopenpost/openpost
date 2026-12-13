CREATE INDEX tracked_link_certificate_claims_idx ON tracked_link_domains (hostname, challenge) WHERE status IN ('pending', 'active');
