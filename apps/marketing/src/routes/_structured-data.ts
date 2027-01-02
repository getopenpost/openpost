import brand from '../../../../config/public-brand.json';
import { planCatalog, selfHostedDeployment } from '@openpost/plan-catalog';
import {
	browserExtensions,
	marketingRouteManifest,
	type MarketingRouteEntry
} from '@openpost/social-images/marketing';
import {
	agentPublishingDocsUrl,
	developerDocsUrl,
	discordCommunityUrl,
	faqs,
	githubUrl,
	siteUrl,
	supportEmail,
	userDocsUrl
} from './_marketing';

const websiteId = `${siteUrl}/#website`;
const softwareId = `${siteUrl}/#software`;
const organizationId = `${siteUrl}/#organization`;
const operatorId = `${siteUrl}/#operator`;

function pageType(path: string) {
	if (path === '/about') return 'AboutPage';
	if (path === '/contact') return 'ContactPage';
	if (path === '/faq') return 'FAQPage';
	return 'WebPage';
}

const sectionNames = new Map([
	['/platforms', 'Platforms'],
	['/tools', 'Free tools'],
	['/guides', 'Guides']
]);

const manifestByPath = new Map(marketingRouteManifest.map((route) => [route.path, route]));

// Nested catalogue pages get Home > Section > Page; top-level pages need no trail.
function breadcrumbData(entry: MarketingRouteEntry) {
	const section = `/${entry.path.split('/')[1]}`;
	const sectionEntry = manifestByPath.get(section);
	const sectionName = sectionNames.get(section);
	if (section === entry.path || !sectionEntry || !sectionName) return undefined;
	const items = [
		{ name: 'Home', item: siteUrl },
		{ name: sectionName, item: sectionEntry.canonical },
		{ name: entry.socialTitle, item: entry.canonical }
	];
	return {
		'@id': `${entry.canonical}#breadcrumb`,
		'@type': 'BreadcrumbList',
		itemListElement: items.map((item, index) => ({
			'@type': 'ListItem',
			position: index + 1,
			...item
		}))
	};
}

function articleData(entry: MarketingRouteEntry) {
	if (!entry.path.startsWith('/guides/')) return undefined;
	const article = {
		'@id': `${entry.canonical}#article`,
		'@type': 'Article',
		headline: entry.socialTitle,
		description: entry.description,
		url: entry.canonical,
		image: entry.imageUrl,
		inLanguage: 'en',
		author: { '@id': organizationId },
		publisher: { '@id': organizationId },
		mainEntityOfPage: { '@id': `${entry.canonical}#webpage` },
		about: { '@id': softwareId }
	};
	return entry.lastModified ? { ...article, dateModified: entry.lastModified } : article;
}

// Prices come from the plan catalogue so markup never drifts from checkout.
function offersData() {
	const pricingUrl = `${siteUrl}/pricing`;
	return [
		...planCatalog.plans.map((plan) => ({
			'@type': 'Offer',
			name: `OpenPost Hosted ${plan.name}`,
			description: plan.description,
			price: String(plan.monthly_price_usd),
			priceCurrency: 'USD',
			url: pricingUrl,
			priceSpecification: {
				'@type': 'UnitPriceSpecification',
				price: String(plan.monthly_price_usd),
				priceCurrency: 'USD',
				unitText: 'MONTH'
			}
		})),
		{
			'@type': 'Offer',
			name: 'OpenPost self-hosted',
			price: String(selfHostedDeployment.software_fee_usd),
			priceCurrency: 'USD',
			url: selfHostedDeployment.documentation_url
		}
	];
}

function pageData(entry: MarketingRouteEntry, breadcrumb: ReturnType<typeof breadcrumbData>) {
	const page = {
		'@id': `${entry.canonical}#webpage`,
		'@type': pageType(entry.path),
		url: entry.canonical,
		name: entry.title,
		description: entry.description,
		inLanguage: 'en',
		isPartOf: { '@id': websiteId },
		about: { '@id': softwareId },
		publisher: { '@id': organizationId },
		primaryImageOfPage: { '@type': 'ImageObject', url: entry.imageUrl }
	};
	const data = breadcrumb ? { ...page, breadcrumb: { '@id': breadcrumb['@id'] } } : page;
	if (entry.path === '/faq') {
		return {
			...data,
			mainEntity: faqs.map((faq) => ({
				'@type': 'Question',
				name: faq.question,
				acceptedAnswer: {
					'@type': 'Answer',
					text: faq.answer
				}
			}))
		};
	}
	return data;
}

export function structuredDataForMarketingPage(entry: MarketingRouteEntry) {
	const extension = browserExtensions.find((item) => `/tools/${item.slug}` === entry.path);
	const breadcrumb = breadcrumbData(entry);
	const article = articleData(entry);
	const withOffers = entry.path === '/' || entry.path === '/pricing';
	const softwareBase = {
		'@id': softwareId,
		'@type': ['SoftwareApplication', 'WebApplication'],
		name: 'OpenPost',
		url: siteUrl,
		applicationCategory: 'BusinessApplication',
		operatingSystem: 'Web, Android',
		description:
			'An all-in-one social publishing workspace with a web app, Android app, HTTP API, CLI, MCP server, and self-hosted deployment option.',
		softwareHelp: {
			'@type': 'WebPage',
			url: userDocsUrl
		},
		license: `${githubUrl}/blob/main/LICENSE`,
		author: { '@id': operatorId },
		featureList: [
			'Destination-specific social content',
			'Scheduling and durable publishing jobs',
			'Visual workflows with GitHub, RSS, AI, and post review',
			'Media library and editors',
			'Branded short links and click tracking by post and network',
			'Analytics and supported conversations',
			'HTTP API, CLI, and MCP automation',
			'Self-hosted deployment'
		],
		sameAs: brand.sameAs,
		publisher: { '@id': organizationId },
		image: brand.logo,
		subjectOf: [developerDocsUrl, agentPublishingDocsUrl, discordCommunityUrl].map((url) => ({
			'@type': 'WebPage',
			url
		}))
	};
	const software = withOffers ? { ...softwareBase, offers: offersData() } : softwareBase;
	return {
		'@context': 'https://schema.org',
		'@graph': [
			...(entry.kind === 'tool'
				? [
						{
							'@id': `${entry.canonical}#tool`,
							'@type': extension ? 'SoftwareApplication' : 'WebApplication',
							name: entry.socialTitle,
							url: entry.canonical,
							description: entry.description,
							applicationCategory: 'MultimediaApplication',
							operatingSystem: extension ? 'Chrome, Brave, Edge, Firefox' : 'Web',
							isAccessibleForFree: true,
							offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
							publisher: { '@id': organizationId }
						}
					]
				: []),
			{
				'@id': websiteId,
				'@type': 'WebSite',
				name: 'OpenPost',
				url: siteUrl,
				description:
					'OpenPost helps solo founders create, adapt, schedule, publish, and track social content from one workspace.',
				inLanguage: 'en',
				publisher: { '@id': organizationId },
				about: { '@id': softwareId }
			},
			software,
			{
				'@id': `${siteUrl}/#source`,
				'@type': 'SoftwareSourceCode',
				name: 'OpenPost source code',
				codeRepository: githubUrl,
				programmingLanguage: ['Go', 'TypeScript', 'Svelte'],
				license: `${githubUrl}/blob/main/LICENSE`,
				runtimePlatform: ['Web', 'Linux', 'Android'],
				about: { '@id': softwareId }
			},
			{
				'@id': organizationId,
				'@type': 'Organization',
				name: brand.name,
				url: brand.url,
				description: brand.shortDescription,
				logo: { '@type': 'ImageObject', url: brand.logo, width: 512, height: 512 },
				email: brand.email,
				sameAs: brand.sameAs,
				founder: { '@id': operatorId },
				contactPoint: {
					'@type': 'ContactPoint',
					contactType: 'customer support',
					email: brand.email,
					url: `${siteUrl}/contact`,
					availableLanguage: ['English', 'Portuguese']
				}
			},
			{
				'@id': operatorId,
				'@type': 'Person',
				name: 'Rodrigo Dias',
				url: `${siteUrl}/about`,
				email: supportEmail,
				homeLocation: {
					'@type': 'Place',
					address: {
						'@type': 'PostalAddress',
						addressLocality: 'Porto',
						addressCountry: 'PT'
					}
				},
				contactPoint: {
					'@type': 'ContactPoint',
					contactType: 'customer support',
					email: supportEmail,
					url: `${siteUrl}/contact`,
					availableLanguage: ['English', 'Portuguese']
				}
			},
			pageData(entry, breadcrumb),
			...(breadcrumb ? [breadcrumb] : []),
			...(article ? [article] : [])
		]
	};
}
