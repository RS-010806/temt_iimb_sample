import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BadgeCheck, Building2, Gauge, Landmark, Lock, Route, Truck, Zap } from "lucide-react";
import { CEA_GRID_KG_PER_KWH, ENGINE_V2_VERSION, INDIA_GRID_KG_PER_KWH, SOURCES } from "@temt/calculator";
import { Footer, Header } from "@/components/site-chrome";
import { JsonLd, ORGANIZATION, SITE_URL, breadcrumbs, pageMetadata } from "@/components/seo";

export const metadata: Metadata = pageMetadata({
  title: "Methodology",
  description: "How TEMT measures freight emissions: ISO 14083 transport chains, well-to-wheel results, India-specific emission factors from IIM Bangalore, distance types, data quality, GHG Protocol scopes and BRSR mapping.",
  path: "/methodology/",
});

const STEPS = [
  { icon: Route, title: "Build the transport chain", body: "A shipment is split into legs (road, rail, air, sea, waterway) and hub operations such as terminals and warehouses, as ISO 14083 defines them." },
  { icon: Truck, title: "Establish the activity", body: "Tonnes moved over the distance travelled, or better, the fuel or electricity actually used, which counts as primary data." },
  { icon: Gauge, title: "Apply India-specific intensity", body: "The emission intensity for that vehicle class, fuel, train, aircraft or vessel, from TEMT's validated factor library." },
  { icon: Zap, title: "Report well-to-wheel", body: "Emissions from operating the vehicle (tank-to-wheel) plus producing and delivering its energy (well-to-tank), in CO₂ equivalent." },
];

const GOVERNANCE = [
  { icon: BadgeCheck, title: "ISO 14083:2023", body: "TEMT was the first platform in India certified to the international standard for transport-chain emissions (December 2024)." },
  { icon: Lock, title: "ISO/IEC 27001:2022", body: "TEMT's information security management system is certified by SGS." },
  { icon: Landmark, title: "DPIIT and ULIP", body: "Adopted by the Department for Promotion of Industry and Internal Trade; TEMT's emission factors API is integrated with the Unified Logistics Interface Platform." },
  { icon: Building2, title: "IIM Bangalore", body: "Developed by the TCI–IIMB Supply Chain Sustainability Lab, founded by Transport Corporation of India and IIM Bangalore." },
];

export default function MethodologyPage() {
  return (
    <>
      <Header />
      <JsonLd data={[breadcrumbs([["Home", "/"], ["Methodology", "/methodology/"]]), {
        "@context": "https://schema.org", "@type": "TechArticle", headline: "How TEMT measures freight emissions", url: `${SITE_URL}/methodology/`,
        description: "TEMT quantifies freight emissions to ISO 14083:2023 with India-specific emission factors developed at IIM Bangalore.",
        about: ["ISO 14083", "Freight emissions", "Scope 3 Category 4", "BRSR Principle 6"], inLanguage: "en-IN", image: `${SITE_URL}/og.png`,
        author: ORGANIZATION, publisher: ORGANIZATION,
      }]} />
      <main id="main" className="bg-paper">
        <section className="bg-gradient-to-br from-maroon-800 via-maroon-900 to-maroon-950 py-16 text-white md:py-20">
          <div className="container-page max-w-4xl">
            <p className="eyebrow eyebrow-light">Methodology</p>
            <h1 className="display mt-3 text-[40px] md:text-[54px]">How TEMT measures freight emissions.</h1>
            <p className="mt-4 max-w-2xl text-[17px] leading-relaxed text-maroon-100">TEMT quantifies emissions to ISO 14083:2023, the international standard for transport chains, using India-specific emission factors developed at IIM Bangalore. Every result states the basis an auditor needs to check it.</p>
          </div>
        </section>

        <section className="container-page max-w-5xl py-14">
          <h2 className="display text-[30px]">From a shipment to a number</h2>
          <ol className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((step, index) => {
              const Icon = step.icon;
              return (
                <li key={step.title} className="rounded-2xl border border-stone-200 bg-white p-5">
                  <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-maroon-700 text-white"><Icon size={19} aria-hidden="true" /></span><span className="text-[12px] font-bold uppercase tracking-[0.12em] text-maroon-700">Step {index + 1}</span></div>
                  <h3 className="mt-4 text-[16px] font-bold">{step.title}</h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-grey-700">{step.body}</p>
                </li>
              );
            })}
          </ol>
        </section>

        <article className="container-page prose-temt max-w-4xl pb-6">
          <h2>Emission factors</h2>
          <ul>
            <li>TEMT uses India-specific emission factors developed through research conducted by the TCI–IIMB Supply Chain Sustainability Lab and validated as part of TEMT&apos;s ISO 14083 certification. These factors cover seven categories of Indian trucks operating on diesel, petrol, CNG and electricity; Indian Railways&apos; mix of diesel and electric traction; domestic and international air cargo; and coastal and international shipping.</li>
            <li>Since the release of GLEC Framework v3.3, several India-specific emission factors developed by the Lab have also been incorporated into the Framework itself. These include factors for road trucks (Table 13), electric trucks (Table 13a), Indian Railways and domestic air cargo. Developed jointly by Smart Freight Centre (SFC) India and the Lab, these values draw on Indian freight research and data from Indian Railways and the Directorate General of Civil Aviation (DGCA). TEMT uses these published India-specific values directly.</li>
            <li>For international air cargo, TEMT adopts the GLEC Framework v3.3 emission factors specified in Table 1, differentiated by haul distance. For electricity, it uses the Central Electricity Authority&apos;s (CEA) all-India average grid emission factor for FY 2025–26, as published in the CO₂ Baseline Database (Version 22.0), of {CEA_GRID_KG_PER_KWH} kg CO₂/kWh at the point of generation. This is adjusted to account for transmission and distribution losses and upstream fuel production, in accordance with GLEC Framework v3.3, resulting in an emission factor of {INDIA_GRID_KG_PER_KWH} kg CO₂e/kWh at the point of use. Users can alternatively enter an emission factor specific to their electricity supplier.</li>
            <li>For activities where TEMT does not have independently developed India-specific emission factors, such as international container trade lanes, inland waterways and hub operations, it uses the ISO 14083-aligned international default factors provided in GLEC Framework v3.3. For hub operations, TEMT uses the global default factors developed by Fraunhofer IML, which also cover Indian hubs.</li>
            <li>TEMT maintains a single, consistent set of emission factors across the platform. The complete factor library, including the source and version of each emission factor, is available within TEMT, ensuring transparency, traceability and consistency in emissions calculations.</li>
          </ul>

          <h2>Distances</h2>
          <ul>
            <li>ISO 14083 requires the type of distance used in emissions calculations to be clearly specified. TEMT follows this requirement by applying the Shortest Feasible Distance (SFD) for road, rail, inland waterway and sea transport, and the Great-Circle Distance (GCD) between airports for air transport. For all domestic and international flights, an additional allowance of 95 km is added to the GCD, in accordance with the GLEC Framework, to account for routing deviations and holding patterns.</li>
            <li>For each shipment, TEMT provides users with two options for determining transport distance: (i) automatic calculation based on the selected origin, destination and route; or (ii) manual entry of the actual distance recorded in supporting documents such as trip sheets, GPS records, e-way bills or invoices. The distance calculation method used is recorded for every transport leg, ensuring transparency and traceability.</li>
            <li>Rail network and station distances: TEMT&apos;s database of railway stations and freight terminals follows the Freight Operations Information System (FOIS) station master maintained by Indian Railways. It incorporates FOIS codes, station names, railway zones and locations, covering goods sheds, private sidings, container depots and port railheads. For private sidings and depots, the distance is measured from the railway station serving the facility, consistent with the approach followed by FOIS for freight charging.</li>
            <li>Rail distances are calculated using the shortest available route across the Indian Railways network. The underlying network has been reconstructed using the stops of scheduled trains, based on railway data published by DataMeet under the Creative Commons CC0 licence. Tested against the FOIS freight calculator on 7 routes, TEMT&apos;s rail distances are 2.4% apart on average and never more than 4.3%; against Indian Railways timetable distances on 16 routes, 3.3% on average.</li>
            <li>Road distances: TEMT holds the measured road distance between 268 hubs covering every state (cities at least 80 km apart), routed on OpenStreetMap&apos;s road network and kept within India: a route that would cross Nepal or Bangladesh is replaced by the Indian one. For a trip between any two places, including six-digit PIN codes, the ratio of road to straight-line distance is read from the hubs nearest each end and applied to the straight-line distance between them. Tested on 5,676 pairs of cities that were not used to build it, half are within 1.3% of the actual road route, 90% within 5% and 97% within 10%; for trips under 300 km, half are within 5.7%. On 57 test pairs near the borders, against routes kept within India, half are within 2.1%.</li>
            <li>Sea distances: the shortest open-water route between ports, over offshore waypoints joined wherever the straight line between them stays at sea (checked against a land map, with the shallow Palk Strait closed), and over the global shipping-lane network for ports outside TEMT&apos;s list. Tested on 37 voyages against the official Distances Between Ports (NGA Pub. 151), half are within 2.6% and 32 within 5%.</li>
            <li>Inland waterway distances run along the National Waterway, matched to the distances the Inland Waterways Authority of India publishes: on NW-1, Haldia–Farakka 560 km, Farakka–Barh 400 km, Barh–Ghazipur 290 km, Ghazipur–Prayagraj 370 km and Haldia–Varanasi 1,390 km; NW-2, NW-3 and NW-16 match their official lengths of 891, 168 and 121 km.</li>
            <li>Together, these methodologies provide a consistent and transparent approach to distance measurement across transport modes, aligned with ISO 14083 and the GLEC Framework while accounting for the specific characteristics of India&apos;s freight infrastructure.</li>
          </ul>

          <h2>Data quality</h2>
          <ul>
            <li>TEMT classifies the data used for each transport leg into three quality categories: primary, modelled and default. Primary data refers to directly measured fuel or electricity consumption, or carrier-specific emission intensity data. Modelled data is derived using TEMT&apos;s distance and emissions calculation models, while default data uses published emission factors where more specific data is unavailable.</li>
            <li>TEMT reports disclose the proportion of total emissions calculated using each of these three data categories, enabling users to assess the overall data quality and reliability of their emissions inventory. At the shipment level, the data quality rating is determined by the weakest-rated transport leg, ensuring a conservative and transparent assessment.</li>
          </ul>

          <h2>GHG scopes and BRSR reporting</h2>
          <ul>
            <li>TEMT follows the GHG Protocol&apos;s approach to emissions classification. Transportation activities undertaken using a company&apos;s own fleet are classified as Scope 1 when fossil fuels are consumed and Scope 2 when electricity is used to charge company-owned electric vehicles. Transportation services procured by a company for inbound logistics are classified as Scope 3, Category 4 (Upstream Transportation and Distribution). Transportation and distribution of sold products, where the costs are borne by customers, are classified as Scope 3, Category 9 (Downstream Transportation and Distribution).</li>
            <li>TEMT&apos;s reports map these emissions to Principle 6 of SEBI&apos;s Business Responsibility and Sustainability Reporting (BRSR) framework. They also provide emissions intensity indicators, including emissions per tonne-kilometre (tonne-km) of freight transported and emissions per ₹ crore of revenue, supporting corporate sustainability disclosures and performance benchmarking.</li>
          </ul>

          <h2>Reporting and disclosure requirements</h2>
          <ul>
            <li>In accordance with ISO 14083&apos;s reporting requirements, TEMT generates reports that provide a comprehensive account of the transport chain and its associated emissions. These reports disclose the transport services covered, total emissions and mode-wise emissions, emissions intensity, transport activity, the distance measurement methodology adopted for each mode, hub-related activity, and the sources of emission factors used. They also indicate the proportion of emissions calculated using primary data, enabling users to assess the robustness of the reported results.</li>
            <li>For organisations seeking independent verification or assurance, detailed modelling assumptions, calculation parameters and supporting methodological documentation can be made available to assurance providers upon request.</li>
          </ul>
        </article>

        <section className="container-page max-w-5xl py-10">
          <h2 className="display text-[30px]">Certification and governance</h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {GOVERNANCE.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="rounded-2xl border border-stone-200 bg-white p-5">
                  <Icon size={22} className="text-maroon-700" aria-hidden="true" />
                  <h3 className="mt-3 text-[15px] font-bold">{item.title}</h3>
                  <p className="mt-1.5 text-[13.5px] leading-relaxed text-grey-700">{item.body}</p>
                </div>
              );
            })}
          </div>
        </section>

        <article className="container-page prose-temt max-w-4xl pb-16">
          <h2>Limitations</h2>
          <ul>
            <li>Default factors describe typical operations; fuel records or carrier-specific data are more accurate and raise the primary-data share.</li>
            <li>GLEC v3.3's Indian electric-truck values come from manufacturer specifications and limited industry pilots, and will be revised as measured data grows. Heavy rigid trucks of 20–50 t, which Table 13a does not list separately, take its nearest published row. Electric trucks show zero tank-to-wheel emissions; all their emissions are well-to-tank, from producing the electricity. Enter measured charging energy where you can.</li>
            <li>Sea voyages to and from ports outside India follow the global shipping-lane network of Eurostat's searoute model (built from Oak Ridge National Laboratory's Global Shipping Lane Network); world ports come from UN/LOCODE.</li>
            <li>Mode comparisons cover emissions only; check capacity, transit time and cost before switching modes.</li>
          </ul>

          <h2>Sources</h2>
          <ul>{[SOURCES.temt, ...Object.values(SOURCES).filter((source) => source.id !== "temt")].map((source) => <li key={source.id}>{source.publisher} ({source.year}). <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a>.</li>)}</ul>
          <p>Location data: GeoNames (CC BY 4.0) for cities and PIN codes; OurAirports (public domain) for airports. Company directory: NSE Indices NIFTY 500 constituents, retrieved 14 September 2026. Calculation engine {ENGINE_V2_VERSION}.</p>
          <div className="mt-10 flex flex-wrap gap-3">
            <Link prefetch={false} href="/app/factors/" className="btn btn-primary">Open the factor library <ArrowRight size={16} aria-hidden="true" /></Link>
            <Link prefetch={false} href="/app/calculate/" className="btn btn-secondary">Try a calculation</Link>
          </div>
        </article>
      </main>
      <Footer />
    </>
  );
}
