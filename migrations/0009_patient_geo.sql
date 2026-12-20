-- TURA OS — migration 0009: карта пациентов (T-42)
-- Точка пациента ставится вручную на карте или по GPS телефона специалиста на визите.
-- Адреса никуда не отправляются: внешнего геокодирования нет (ADR-018).

alter table patients
  add column geo_lat double precision,
  add column geo_lon double precision,
  add column geo_source text,
  add column geo_updated_at timestamptz,
  add column geo_updated_by uuid references users(id),
  add constraint patients_geo_pair check ((geo_lat is null) = (geo_lon is null)),
  add constraint patients_geo_range check (geo_lat is null or (geo_lat between -90 and 90 and geo_lon between -180 and 180)),
  add constraint patients_geo_source check (geo_source is null or geo_source in ('map', 'gps'));

-- Центр района: пациент без своей точки показывается в центре района с пометкой «примерно».
create table district_geo (
  organization_id uuid not null references organizations(id),
  district text not null,
  lat double precision not null check (lat between -90 and 90),
  lon double precision not null check (lon between -180 and 180),
  updated_at timestamptz not null default now(),
  primary key (organization_id, district)
);
