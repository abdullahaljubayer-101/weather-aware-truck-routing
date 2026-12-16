from django.urls import path

from planner.api import views

urlpatterns = [
    path("health", views.HealthView.as_view(), name="health"),
    path("geocode", views.GeocodeView.as_view(), name="geocode"),
    path("timezone", views.TimezoneView.as_view(), name="timezone"),
    path("plan", views.PlanView.as_view(), name="plan"),
]
