// Made-up sample data for demo mode (?demo). Names are invented.
const H = 3600000;

export function demoSeed() {
  const now = Date.now();
  const at = (hours) => new Date(now + hours * H).toISOString();

  const trades = [
    { id: 't-plumber', slug: 'plumber', name: 'Plumber', name_ne: 'प्लम्बर' },
    { id: 't-electrician', slug: 'electrician', name: 'Electrician', name_ne: 'इलेक्ट्रिसियन' },
    { id: 't-painter', slug: 'painter', name: 'Painter', name_ne: 'पेन्टर' },
    { id: 't-tile', slug: 'tile-marble', name: 'Tile and marble', name_ne: 'टायल र मार्बल' },
    { id: 't-ac', slug: 'ac-appliance', name: 'AC and appliances', name_ne: 'एसी र उपकरण' },
    { id: 't-water', slug: 'water-purifier', name: 'Water purifier', name_ne: 'पानी फिल्टर' },
    { id: 't-labour', slug: 'labour-mistri', name: 'Labour and mistri', name_ne: 'ज्यामी र मिस्त्री' },
  ];

  const worker = (id, full_name, phone, area, trades_, extra = {}) => ({
    id, full_name, phone, area, trades: trades_, verification_status: 'verified', is_available: true,
    has_app: false, notes: '', reference_name: '', reference_phone: '', reference_relation: '', created_at: at(-24 * 20), ...extra,
  });
  const workers = [
    worker('w-ram', 'Ram Bahadur Mahato', '+9779845010101', 'Sauraha', ['t-plumber'], {
      notes: 'Quick, has his own tools. Prefers calls before 7pm.', reference_name: 'Hardware shop, Ratnanagar', reference_phone: '+9779845011111', reference_relation: 'Supplier',
    }),
    worker('w-sita', 'Sita Chaudhary', '+9779855020202', 'Bachhauli', ['t-electrician'], { notes: 'Did the wiring at two guest houses.' }),
    worker('w-hari', 'Hari Prasad Tharu', '+9779865030303', 'Ratnanagar', ['t-ac', 't-electrician']),
    worker('w-bikash', 'Bikash Gurung', '+9779815040404', 'Sauraha', ['t-painter', 't-labour'], { is_available: false, notes: 'Away until Sunday.' }),
    worker('w-dinesh', 'Dinesh Kumal', '+9779825050505', 'Bharatpur', ['t-plumber', 't-water'], { verification_status: 'pending', notes: 'Found on Facebook group. Video call done, references not called yet.' }),
    worker('w-mohan', 'Mohan Shrestha', '+9779805060606', 'Tandi', ['t-tile']),
  ];

  const client = (id, name, kind, contact_name, phone, area, extra = {}) => ({
    id, name, kind, contact_name, phone, area, address: '', notes: '', created_at: at(-24 * 10), ...extra,
  });
  const clients = [
    client('c-hornbill', 'Green Hornbill Lodge', 'hotel', 'Manager Prakash', '+9779841100100', 'Sauraha', { notes: 'Pays by eSewa at month end. Gate closes at 10pm.' }),
    client('c-riverside', 'Riverside Guest House', 'hotel', 'Kamala didi', '056-580123', 'Sauraha'),
    client('c-salgrove', 'Sal Grove Resort', 'hotel', 'Front desk', '+9779851200200', 'Bachhauli', { address: 'Near the elephant breeding centre road' }),
    client('c-tharukitchen', 'Tharu Kitchen', 'restaurant', 'Suresh', '+9779861300300', 'Sauraha'),
    client('c-sunset', 'Sunset Cafe', 'restaurant', 'Owner Anil', '+9779811400400', 'Sauraha'),
    client('c-rai', 'Mr. Rai (home)', 'home', '', '+9779821500500', 'Ratnanagar'),
  ];

  let n = 0;
  const job = (fields) => ({
    id: `j-${++n}`, job_number: n, service_id: null, location: null, urgency: 'normal', scheduled_for: null,
    status: 'new', professional_id: null, quoted_price: null, final_price: null, worker_share: null, our_share: null,
    payment_status: 'unpaid', amount_received: 0, paid_via: null, collected_by: null, rating: null, cancel_reason: null,
    assigned_at: null, started_at: null, done_at: null, cancelled_at: null, created_by: 'demo-me', created_at: at(-3), updated_at: at(-3),
    ...fields,
  });
  const done = (fields) => job({ status: 'done', payment_status: 'paid', paid_via: 'cash', collected_by: 'worker', ...fields });
  const jobs = [
    done({ client_id: 'c-hornbill', service_id: 't-plumber', problem: 'Geyser pipe leaking in room 12', professional_id: 'w-ram', final_price: 1800, worker_share: 1500, amount_received: 1800, rating: 5, created_at: at(-24 * 6), done_at: at(-24 * 6 + 4) }),
    done({ client_id: 'c-tharukitchen', service_id: 't-electrician', problem: 'Kitchen exhaust fan stopped', professional_id: 'w-sita', final_price: 1200, worker_share: 1000, amount_received: 1200, paid_via: 'esewa', collected_by: 'team', rating: 4, created_at: at(-24 * 5), done_at: at(-24 * 5 + 3) }),
    done({ client_id: 'c-salgrove', service_id: 't-ac', problem: 'Two AC units not cooling, need gas check', professional_id: 'w-hari', final_price: 4500, worker_share: 3800, amount_received: 2000, payment_status: 'part_paid', created_at: at(-24 * 3), done_at: at(-24 * 3 + 5) }),
    done({ client_id: 'c-riverside', service_id: 't-painter', problem: 'Repaint reception wall after damp', professional_id: 'w-bikash', final_price: 6000, worker_share: 5000, amount_received: 0, payment_status: 'unpaid', created_at: at(-24 * 2), done_at: at(-30) }),
    job({ client_id: 'c-hornbill', service_id: 't-electrician', problem: 'Lights flickering in rooms 3 and 4, guests complained', location: 'Rooms 3–4', urgency: 'emergency', created_at: at(-0.6) }),
    job({ client_id: 'c-sunset', service_id: 't-plumber', problem: 'Sink drain blocked behind the bar', location: 'Bar', urgency: 'today', created_at: at(-1.5) }),
    job({ client_id: 'c-salgrove', service_id: 't-tile', problem: 'Bathroom floor tiles cracked, quote first', location: 'Cottage 2', scheduled_for: at(26), quoted_price: 3500, created_at: at(-5) }),
    job({ client_id: 'c-rai', service_id: 't-water', problem: 'Water purifier filter change', status: 'assigned', professional_id: 'w-dinesh', scheduled_for: at(3), assigned_at: at(-2), quoted_price: 900, created_at: at(-4) }),
    job({ client_id: 'c-tharukitchen', service_id: 't-plumber', problem: 'New tap for the washing area', status: 'in_progress', professional_id: 'w-ram', scheduled_for: at(-1), assigned_at: at(-6), started_at: at(-1), quoted_price: 700, created_at: at(-8) }),
  ].map((j) => ({ ...j, our_share: j.final_price != null && j.worker_share != null ? j.final_price - j.worker_share : null }));

  const events = [];
  for (const j of jobs) {
    events.push({ id: events.length + 1, job_id: j.id, kind: 'created', note: 'Job recorded', created_by: 'demo-me', created_at: j.created_at });
    if (j.professional_id) {
      const w = workers.find((x) => x.id === j.professional_id);
      events.push({ id: events.length + 1, job_id: j.id, kind: 'worker', note: `Worker: ${w.full_name}`, created_by: 'demo-me', created_at: j.assigned_at ?? j.created_at });
    }
  }
  events.push({ id: events.length + 1, job_id: 'j-3', kind: 'note', note: 'Manager says the rest will be paid on Friday.', created_by: 'demo-me', created_at: at(-24 * 2) });

  return { trades, workers, clients, jobs, events, lastNumber: n };
}
