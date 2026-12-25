import pulumi

from catalog import Catalog, Retirement, read_catalog
from event import provision

catalog = Catalog.model_validate_json(read_catalog())
event = catalog.select(pulumi.get_stack())
review = pulumi.Config().get_object("retirement")
retirement = Retirement.model_validate(review) if review is not None else None
pulumi.export("handoff", pulumi.Output.secret(provision(catalog, event, retirement)))
