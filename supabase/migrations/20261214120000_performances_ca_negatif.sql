-- Un export Tempo peut porter un CA ou des heures négatifs (avoir, régularisation).
-- Les réels agence doivent rester identiques à l'App : le signe est conservé.
alter table public.performances_clients drop constraint if exists performances_clients_chiffre_affaires_check;
alter table public.performances_clients drop constraint if exists performances_clients_heures_facturees_check;
