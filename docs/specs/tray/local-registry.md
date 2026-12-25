# Same-project registry
Apply local-registry.sql after both base schemas with the exact central URL. Restrict local reads and writes by auth.uid(), project code and local connection membership. No new user grants. Retain remote gateway behavior. Test anonymous denial, nonmember denial, reader, writer, revocation and cross-project isolation. Do not rerun the base deny policy after migration.
